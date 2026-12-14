import { Prisma } from "@prisma/client";
import { prisma } from "./db";

// The ONLY function allowed to send a WhatsApp message — every gate
// (opt-out, terminal stage, quiet hours, daily cap, approved template,
// complete params) lives here, not in the UI or the tick route, so there is
// no path that can send a message without going through all of them.
//
// Messages go out through WASI (the client's WhatsApp hub), which holds the
// Meta connection. Everything proactive is a Meta-approved template, valid
// whether or not a session is open. The one exception is sendWaAutoReply:
// free text, sent only in answer to a message the customer just sent, so
// always inside WhatsApp's 24-hour reply window.

const WASI_DEFAULT_BASE = "https://wasi.sirahagents.com";
const MEDIA_HEADERS = new Set(["IMAGE", "VIDEO", "DOCUMENT"]);
const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;

// A Date whose UTC getters read as IST wall-clock time — a lightweight way
// to do IST calendar arithmetic without a timezone library dependency. Only
// ever read via getUTC*() accessors; never treat this as a real instant.
function nowIST(): Date {
  return new Date(Date.now() + IST_OFFSET_MS);
}

export function startOfTodayIST(): Date {
  const ist = nowIST();
  return new Date(Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), ist.getUTCDate()) - IST_OFFSET_MS);
}

export function startOfTomorrowIST(): Date {
  return new Date(startOfTodayIST().getTime() + 86400000);
}

// Quiet if start === end means "no window configured". When start < end the
// window doesn't wrap (e.g. 1..5); when start > end it wraps past midnight
// (e.g. 21..9 is quiet 21:00-23:59 and 00:00-08:59).
export function isQuietHour(hour: number, start: number, end: number): boolean {
  if (start === end) return false;
  return start < end ? hour >= start && hour < end : hour >= start || hour < end;
}

export function nextQuietHoursEnd(quietEndHour: number): Date {
  const ist = nowIST();
  let target = new Date(
    Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), ist.getUTCDate(), quietEndHour) - IST_OFFSET_MS
  );
  if (target.getTime() <= Date.now()) target = new Date(target.getTime() + 86400000);
  return target;
}

// WhatsApp's Cloud API wants the full MSISDN with country code, no "+" — the
// contactKey normalization in leads-import.ts intentionally strips the
// country code instead (for dedup), so this is a deliberately separate,
// smaller helper: a bare 10-digit Indian mobile gets "91" prefixed, anything
// else is passed through digits-only on a best-effort basis.
// Returns "" when `raw` is not a plausible MSISDN, which the caller treats as
// "no usable phone number". Returning the leftover digits unconditionally was
// unsafe: sendWaMessage falls back to Lead.phoneMasked when phoneNumber is
// blank, and a mask like "98765*****" reduces to "98765" — a non-empty string
// that passes a truthiness check and gets handed to the Cloud API as a
// recipient. E.164 allows at most 15 digits and no national number is shorter
// than 8, so anything outside that is rejected rather than dialled.
export function toWhatsAppRecipient(raw: string): string {
  const digits = raw.replace(/\D/g, "");
  if (digits.length === 10) return `91${digits}`; // bare Indian mobile
  if (digits.length >= 11 && digits.length <= 15) return digits; // already country-prefixed
  return "";
}

async function callWasiSend(payload: unknown): Promise<{ ok: boolean; status: number; json: unknown }> {
  const base = (process.env.WASI_BASE_URL || WASI_DEFAULT_BASE).replace(/\/+$/, "");
  const res = await fetch(`${base}/api/v1/messages`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${process.env.WASI_API_KEY}` },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(30_000),
  });
  const json = await res.json().catch(() => null);
  return { ok: res.ok, status: res.status, json };
}

/**
 * The value for every placeholder the template declares, or the first one
 * missing. `customer_name` defaults to the lead's name; anything else must be
 * supplied by the caller. Sending with a blank placeholder would put
 * "வணக்கம் ," in front of a customer, so a gap refuses the send instead.
 */
export function resolveTemplateParams(
  names: string[],
  given: Record<string, string>,
  leadName: string
): { params: Record<string, string> } | { missing: string } {
  const params: Record<string, string> = {};
  for (const name of names) {
    const value = (given[name] ?? (name === "customer_name" ? leadName : "")).trim();
    if (!value) return { missing: name };
    params[name] = value;
  }
  return { params };
}

export type SendOutcome =
  | { kind: "sent"; waMessageId: string | null }
  | { kind: "deferred"; reason: "quiet_hours" | "daily_cap"; retryAt: Date }
  | { kind: "stopped"; reason: "opt_out" | "stage" }
  | { kind: "refused"; reason: string }
  | { kind: "failed"; reason: string };

/**
 * Attempt one template send to one lead. Every gate is checked in order —
 * cheapest/most permanent first — and the first one that fires short-circuits
 * everything after it:
 *
 *   1. opt-out            -> stopped (and the enrollment, if any, is stopped)
 *   2. terminal stage      -> stopped (won/lost — nurturing's job is done), unless ignoreWonLost
 *   3. unapproved template -> refused (hard misconfiguration, not retried)
 *   4. quiet hours          -> deferred (retry after the window ends)
 *   5. per-lead daily cap   -> deferred (retry tomorrow)
 *
 * Only past all five gates (and a complete set of params) does this call WASI. Every actual
 * API attempt — success or failure — writes one WaMessage row with the
 * verbatim response, in the spirit of LeadImport's audit trail. A refusal or
 * stop that never reached the API writes no WaMessage row; the outcome
 * itself (and, for enrollments, the stopReason) is that decision's record.
 */
export async function sendWaMessage(opts: {
  leadId: string;
  templateId: string;
  enrollmentId?: string | null;
  /** Values for the template's named placeholders. */
  params?: Record<string, string>;
  /** Public HTTPS URL of the header file, for a template with a media header. */
  headerMediaUrl?: string | null;
  /** For flows set to keep running after the lead is won/lost (e.g. delivery updates). */
  ignoreWonLost?: boolean;
}): Promise<SendOutcome> {
  const lead = await prisma.lead.findUnique({ where: { id: opts.leadId }, include: { stage: true } });
  if (!lead) return { kind: "refused", reason: "Lead not found" };

  if (lead.whatsappOptOut) {
    if (opts.enrollmentId) {
      await prisma.waEnrollment.updateMany({
        where: { id: opts.enrollmentId, status: "active" },
        data: { status: "stopped", stopReason: "opt_out" },
      });
    }
    return { kind: "stopped", reason: "opt_out" };
  }

  if (!opts.ignoreWonLost && lead.stage && (lead.stage.isWon || lead.stage.isLost)) {
    if (opts.enrollmentId) {
      await prisma.waEnrollment.updateMany({
        where: { id: opts.enrollmentId, status: "active" },
        data: { status: "stopped", stopReason: "stage" },
      });
    }
    return { kind: "stopped", reason: "stage" };
  }

  const template = await prisma.waTemplate.findUnique({ where: { id: opts.templateId } });
  if (!template || !template.active || !template.approved) {
    return { kind: "refused", reason: "Template is not an approved, active WhatsApp template" };
  }

  const recipient = toWhatsAppRecipient(lead.phoneNumber || lead.phoneMasked);
  if (!recipient) return { kind: "refused", reason: "Lead has no usable phone number" };

  const resolved = resolveTemplateParams(template.params, opts.params ?? {}, lead.customerName ?? "");
  if ("missing" in resolved) return { kind: "refused", reason: `No value for {{${resolved.missing}}}` };
  if (MEDIA_HEADERS.has(template.headerType) && !opts.headerMediaUrl) {
    return { kind: "refused", reason: `Template ${template.name} needs a ${template.headerType.toLowerCase()} file` };
  }

  const settings = await prisma.settings.findUnique({ where: { id: "default" } });
  const quietStart = settings?.waQuietHoursStart ?? 21;
  const quietEnd = settings?.waQuietHoursEnd ?? 9;
  const dailyCap = settings?.waDailyCapPerLead ?? 3;

  const currentHourIST = nowIST().getUTCHours();
  if (isQuietHour(currentHourIST, quietStart, quietEnd)) {
    return { kind: "deferred", reason: "quiet_hours", retryAt: nextQuietHoursEnd(quietEnd) };
  }

  // Counts every outbound attempt today regardless of status, not just
  // successful ones — the cap is a guardrail on how much traffic this lead
  // is generating, not just on confirmed deliveries.
  const sentToday = await prisma.waMessage.count({
    where: { leadId: opts.leadId, direction: "out", autoReplyId: null, createdAt: { gte: startOfTodayIST() } },
  });
  if (sentToday >= dailyCap) {
    return { kind: "deferred", reason: "daily_cap", retryAt: startOfTomorrowIST() };
  }

  const clientId = process.env.WASI_CLIENT_ID;
  if (!process.env.WASI_API_KEY || !clientId) {
    return { kind: "refused", reason: "WhatsApp (WASI) is not configured on the server" };
  }

  const payload = {
    client_id: clientId,
    to: recipient,
    type: "template",
    template: template.name,
    params: resolved.params,
    ...(opts.headerMediaUrl ? { headerMediaUrl: opts.headerMediaUrl } : {}),
  };

  let result: { ok: boolean; status: number; json: unknown };
  try {
    result = await callWasiSend(payload);
  } catch (e) {
    // Network failure or timeout: nothing was accepted, so record it like any
    // other failed attempt and let the caller retry.
    result = { ok: false, status: 0, json: { error: { message: e instanceof Error ? e.message : String(e) } } };
  }
  const body = result.json as { id?: string; message_id?: string; error?: { message?: string } } | null;
  const waMessageId = body?.id ?? body?.message_id ?? null;
  const errorMessage = body?.error?.message;

  await prisma.waMessage.create({
    data: {
      leadId: opts.leadId,
      enrollmentId: opts.enrollmentId ?? null,
      templateId: template.id,
      direction: "out",
      waMessageId,
      status: result.ok ? "sent" : "failed",
      body: template.name,
      apiResponse: (result.json ?? {}) as Prisma.InputJsonValue,
      sentAt: result.ok ? new Date() : null,
    },
  });

  return result.ok
    ? { kind: "sent", waMessageId }
    : { kind: "failed", reason: errorMessage ?? `WASI returned HTTP ${result.status}` };
}

/** The same rule doesn't answer the same customer twice within this window, so a chatty customer isn't flooded. */
export const AUTO_REPLY_REPEAT_MS = 12 * 60 * 60 * 1000;

/**
 * Answer an incoming message with a chatbot rule's text. Called only from the
 * inbound webhook, right after the customer wrote, so quiet hours and the
 * daily cap (which guard unsolicited messages) don't apply; opt-out does.
 */
export async function sendWaAutoReply(
  leadId: string,
  rule: { id: string; replyText: string }
): Promise<{ kind: "sent" | "skipped" | "failed"; reason?: string }> {
  const lead = await prisma.lead.findUnique({ where: { id: leadId } });
  if (!lead || lead.whatsappOptOut) return { kind: "skipped", reason: "opted out" };
  const recipient = toWhatsAppRecipient(lead.phoneNumber || lead.phoneMasked);
  if (!recipient) return { kind: "skipped", reason: "no usable phone number" };
  const clientId = process.env.WASI_CLIENT_ID;
  if (!process.env.WASI_API_KEY || !clientId) return { kind: "skipped", reason: "WASI not configured" };
  const recent = await prisma.waMessage.count({
    where: { leadId, autoReplyId: rule.id, createdAt: { gte: new Date(Date.now() - AUTO_REPLY_REPEAT_MS) } },
  });
  if (recent > 0) return { kind: "skipped", reason: "already answered recently" };

  let result: { ok: boolean; status: number; json: unknown };
  try {
    result = await callWasiSend({ client_id: clientId, to: recipient, type: "text", body: rule.replyText });
  } catch (e) {
    result = { ok: false, status: 0, json: { error: { message: e instanceof Error ? e.message : String(e) } } };
  }
  const body = result.json as { id?: string; message_id?: string; error?: { message?: string } } | null;
  await prisma.waMessage.create({
    data: {
      leadId,
      autoReplyId: rule.id,
      direction: "out",
      waMessageId: body?.id ?? body?.message_id ?? null,
      status: result.ok ? "sent" : "failed",
      body: rule.replyText.slice(0, 1000),
      apiResponse: (result.json ?? {}) as Prisma.InputJsonValue,
      sentAt: result.ok ? new Date() : null,
    },
  });
  return result.ok ? { kind: "sent" } : { kind: "failed", reason: body?.error?.message ?? `WASI returned HTTP ${result.status}` };
}
