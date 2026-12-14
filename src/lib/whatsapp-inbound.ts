import { createHash } from "crypto";

// Inbound-reply classification for the WhatsApp Cloud API webhook.
//
// Extracted out of api/v1/whatsapp/webhook/route.ts because a Next.js route
// module may only export the route contract itself (GET/POST/runtime/
// dynamic/...) — any other export is a build error — so this logic could not
// otherwise be unit-tested. See scripts/e2e/run-offline.ts (TC-WA-05).

// English + the Tamil equivalent, matched case- and whitespace-insensitively.
export const STOP_KEYWORDS = ["stop", "unsubscribe", "cancel", "நிறுத்து", "வேண்டாம்"];

/**
 * True when a customer's reply is an opt-out request.
 *
 * Matched as the WHOLE message or as a standalone word inside it — never as a
 * bare substring. A substring test (`text.includes("stop")`) silently opts out
 * any lead who writes "non-stop", "stopper", or "cancellation", which is a
 * permanent, customer-visible mistake: `whatsappOptOut` is never automatically
 * cleared, so the factory loses the ability to message that lead at all.
 *
 * Word boundaries are computed with a Unicode-aware split rather than `\b`,
 * which is ASCII-only in JavaScript regex and would never match the Tamil
 * keywords.
 */
export function isStopMessage(text: string): boolean {
  const normalized = text.trim().toLowerCase();
  if (!normalized) return false;

  // Whole message is the keyword (possibly with trailing punctuation).
  if (STOP_KEYWORDS.some((k) => normalized === k)) return true;

  // Otherwise split into words on anything that isn't a letter or digit in any
  // script, so "stop." / "STOP!" / "please stop" match while "stopper" and
  // "cancellation" — the cases a substring test got wrong — do not.
  //
  // A hyphenated "non-stop" still matches, since the hyphen is a word
  // separator. That is the deliberate trade-off: keyword opt-out cannot
  // distinguish intent ("I'll stop by tomorrow" matches too), and under-
  // detecting a genuine opt-out is the worse failure of the two.
  const words = normalized.split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  return words.some((w) => STOP_KEYWORDS.includes(w));
}

// ─── Incoming messages from WASI ────────────────────────────────────────

export type InboundMessage = { from: string; id: string; text: string; at: Date };

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown) => (typeof v === "string" || typeof v === "number" ? String(v) : "");

function toInbound(m: Obj): InboundMessage | null {
  if (m.from_me === true || m.fromMe === true || m.direction === "out" || m.direction === "outbound") return null;
  const contact = isObj(m.contact) ? m.contact : {};
  const from = str(m.from ?? m.phone ?? m.wa_id ?? m.sender ?? contact.wa_id ?? contact.phone);
  if (!from) return null;
  const text =
    typeof m.text === "string" ? m.text : str((isObj(m.text) ? m.text.body : undefined) ?? m.body ?? m.caption);
  const ts = m.timestamp ?? m.sent_at ?? m.created_at ?? m.createdAt;
  const n = Number(ts);
  const at = Number.isFinite(n) && n > 0 ? new Date(n < 1e12 ? n * 1000 : n) : ts ? new Date(str(ts)) : new Date();
  // A redelivery repeats the message id, which is what de-duplicates it.
  const id =
    str(m.id ?? m.message_id ?? m.messageId ?? m.wamid) ||
    `wasi:${createHash("sha256").update(JSON.stringify(m)).digest("hex")}`;
  return { from, id, text, at: Number.isNaN(at.getTime()) ? new Date() : at };
}

/**
 * Customer messages in a WASI webhook delivery. WASI (forwardRunner.js) posts
 * {event, data: {message_id, contact: {wa_id, name}, message: {body, sent_at}}};
 * Meta's own shape (entry → changes → value → messages) is accepted too.
 * Events other than message.received yield nothing.
 */
export function extractInboundMessages(payload: unknown): InboundMessage[] {
  if (!isObj(payload)) return [];
  const event = str(payload.event ?? payload.type);
  if (event && event !== "message.received" && event !== "messages") return [];

  const out: Obj[] = [];
  const collect = (node: unknown) => {
    if (!isObj(node)) return;
    if (Array.isArray(node.entry)) {
      for (const e of node.entry)
        for (const c of isObj(e) && Array.isArray(e.changes) ? e.changes : []) collect(isObj(c) ? c.value : null);
      return;
    }
    if (isObj(node.value)) return collect(node.value);
    if (Array.isArray(node.messages)) return void out.push(...node.messages.filter(isObj));
    if (isObj(node.message)) return void out.push({ ...node, ...node.message });
    if (node.from ?? node.phone ?? node.wa_id) out.push(node);
  };
  collect(isObj(payload.data) ? payload.data : payload);
  return out.map(toInbound).filter((m): m is InboundMessage => m !== null);
}

export type AutoReplyRule = { id: string; matchType: string; keywords: string[]; replyText: string; sortOrder: number };

/**
 * The rule that answers this message: keyword rules in their order, then the
 * first "any message" rule as the fallback. Matching ignores case and
 * surrounding spaces; "contains" is a plain substring (so "price" answers
 * "prices?" and Tamil words work without word boundaries).
 */
export function matchAutoReply<R extends AutoReplyRule>(rules: R[], text: string): R | null {
  const t = text.trim().toLowerCase();
  const kw = (r: R) => r.keywords.map((k) => k.trim().toLowerCase()).filter(Boolean);
  const ordered = [...rules].sort(
    (a, b) => Number(a.matchType === "any") - Number(b.matchType === "any") || a.sortOrder - b.sortOrder
  );
  return (
    ordered.find((r) =>
      r.matchType === "any"
        ? true
        : r.matchType === "exact"
          ? kw(r).includes(t)
          : !!t && kw(r).some((k) => t.includes(k))
    ) ?? null
  );
}
