import { NextRequest, NextResponse } from "next/server";
import { randomUUID } from "crypto";
import { Prisma } from "@prisma/client";
import { authenticateApiRequest } from "@/lib/api-auth";
import { prisma } from "@/lib/db";
import {
  costPaiseForSeconds,
  getActiveRate,
  getBalancePaise,
  recordTranscriptionAudit,
} from "@/lib/transcription-credits";
import {
  FIFTEEN_MIN_MS,
  MINUTE_MS,
  TRANSCRIPTION_LIMITS,
  clientIp,
  rateLimit,
  rateLimitHeaders,
} from "@/lib/rate-limit";

// POST /api/v1/transcription/usage
//
// Called by Aura AFTER a transcription finishes (even partially). Records
// one negative-paise usage row and returns the ledger id. Idempotent on
// `callId` — a retried POST returns the existing row, never double-charges.

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const API_VERSION = "v1";
const MAX_BODY_BYTES = 10_000;
// Sanity cap: an 8-hour call is almost certainly a client bug. Reject
// rather than debit a huge amount against a stuck sender.
const MAX_SECONDS = 8 * 3600;

type ErrorCode =
  | "unauthorized"
  | "server_not_configured"
  | "invalid_json"
  | "invalid_payload"
  | "no_rate_configured"
  | "payload_too_large"
  | "rate_limited"
  | "internal_error";

function err(
  status: number,
  code: ErrorCode,
  message: string,
  requestId: string,
  headers: Record<string, string> = {}
) {
  return NextResponse.json(
    { ok: false, apiVersion: API_VERSION, requestId, error: { code, message } },
    { status, headers: { "X-Request-Id": requestId, ...headers } }
  );
}

export async function POST(req: NextRequest) {
  const requestId = req.headers.get("x-request-id")?.trim() || randomUUID();
  const ip = clientIp(req.headers);

  // ─── 1. Per-IP throttle ───────────────────────────────────────────
  const ipLimit = rateLimit(
    `tx:ip:${ip}`,
    TRANSCRIPTION_LIMITS.perIpPerMinute(),
    MINUTE_MS
  );
  if (!ipLimit.ok) {
    await recordTranscriptionAudit({
      kind: "usage",
      outcome: "throttled",
      statusCode: 429,
      requestId,
      message: `per-IP limit for ${ip}`,
    });
    return err(
      429,
      "rate_limited",
      `Rate limit exceeded (per IP): retry after ${ipLimit.retryAfterSec}s.`,
      requestId,
      rateLimitHeaders(ipLimit)
    );
  }

  // ─── 2. Authenticate ────────────────────────────────────────────────
  const auth = authenticateApiRequest(req.headers);
  if (!auth.ok) {
    const failures = rateLimit(
      `tx:authfail:${ip}`,
      TRANSCRIPTION_LIMITS.authFailuresPer15Min(),
      FIFTEEN_MIN_MS
    );
    const status = auth.code === "not_configured" ? 500 : 401;
    await recordTranscriptionAudit({
      kind: "usage",
      outcome: auth.code === "not_configured" ? "error" : "unauthorized",
      statusCode: status,
      requestId,
      message: auth.message,
    });
    if (!failures.ok) {
      return err(
        429,
        "rate_limited",
        `Too many auth failures: retry after ${failures.retryAfterSec}s.`,
        requestId,
        rateLimitHeaders(failures)
      );
    }
    return err(status, auth.code === "not_configured" ? "server_not_configured" : "unauthorized", auth.message, requestId);
  }

  // ─── 3. Per-key throttle ────────────────────────────────────────────
  const keyLimit = rateLimit(
    `tx:key:${auth.identity.label}`,
    TRANSCRIPTION_LIMITS.perKeyPerMinute(),
    MINUTE_MS
  );
  if (!keyLimit.ok) {
    await recordTranscriptionAudit({
      kind: "usage",
      outcome: "throttled",
      statusCode: 429,
      apiKeyLabel: auth.identity.label,
      requestId,
      message: "per-key limit",
    });
    return err(
      429,
      "rate_limited",
      `Rate limit exceeded (per API key): retry after ${keyLimit.retryAfterSec}s.`,
      requestId,
      rateLimitHeaders(keyLimit)
    );
  }
  const limitHeaders = rateLimitHeaders(keyLimit);

  const label = auth.identity.label;

  // ─── 4. Body ────────────────────────────────────────────────────────
  const text = await req.text();
  if (Buffer.byteLength(text, "utf8") > MAX_BODY_BYTES) {
    const msg = `Body exceeds ${MAX_BODY_BYTES} bytes.`;
    await recordTranscriptionAudit({
      kind: "usage",
      outcome: "rejected",
      statusCode: 413,
      apiKeyLabel: label,
      requestId,
      message: msg,
      payload: { _truncatedBody: text.slice(0, 2000) },
    });
    return err(413, "payload_too_large", msg, requestId, limitHeaders);
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    await recordTranscriptionAudit({
      kind: "usage",
      outcome: "rejected",
      statusCode: 400,
      apiKeyLabel: label,
      requestId,
      message: "invalid json",
      payload: { _unparsedBody: text.slice(0, 2000) },
    });
    return err(400, "invalid_json", "Body is not valid JSON.", requestId, limitHeaders);
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    await recordTranscriptionAudit({
      kind: "usage",
      outcome: "rejected",
      statusCode: 400,
      apiKeyLabel: label,
      requestId,
      message: "body not an object",
      payload: parsed,
    });
    return err(400, "invalid_payload", "Body must be a JSON object.", requestId, limitHeaders);
  }

  const body = parsed as Record<string, unknown>;
  const callId = typeof body.callId === "string" ? body.callId.trim() : "";
  const secondsRaw = body.seconds;
  const seconds =
    typeof secondsRaw === "number" && Number.isFinite(secondsRaw) ? Math.floor(secondsRaw) : NaN;

  if (!callId) {
    await recordTranscriptionAudit({
      kind: "usage",
      outcome: "rejected",
      statusCode: 400,
      apiKeyLabel: label,
      requestId,
      message: "callId missing",
      payload: body,
    });
    return err(400, "invalid_payload", "Field 'callId' is required.", requestId, limitHeaders);
  }
  if (!Number.isFinite(seconds) || seconds < 0) {
    await recordTranscriptionAudit({
      kind: "usage",
      outcome: "rejected",
      statusCode: 400,
      apiKeyLabel: label,
      requestId,
      callId,
      message: "seconds invalid",
      payload: body,
    });
    return err(400, "invalid_payload", "Field 'seconds' must be a non-negative integer.", requestId, limitHeaders);
  }
  if (seconds > MAX_SECONDS) {
    await recordTranscriptionAudit({
      kind: "usage",
      outcome: "rejected",
      statusCode: 400,
      apiKeyLabel: label,
      requestId,
      callId,
      message: `seconds over ${MAX_SECONDS} cap`,
      payload: body,
    });
    return err(
      400,
      "invalid_payload",
      `Field 'seconds' exceeds the sanity cap of ${MAX_SECONDS} (8 hours).`,
      requestId,
      limitHeaders
    );
  }

  // ─── 5. Idempotency ─────────────────────────────────────────────────
  const prior = await prisma.creditLedger.findUnique({ where: { callId } });
  if (prior) {
    const balancePaise = await getBalancePaise();
    await recordTranscriptionAudit({
      kind: "usage",
      outcome: "idempotent",
      statusCode: 200,
      apiKeyLabel: label,
      requestId,
      callId,
      message: `replay; ledger=${prior.id}`,
    });
    return NextResponse.json(
      {
        ok: true,
        apiVersion: API_VERSION,
        requestId,
        ledgerId: prior.id,
        costPaise: -prior.paise,
        newBalancePaise: balancePaise,
        overdrawn: balancePaise < 0,
        idempotent: true,
      },
      { headers: { "X-Request-Id": requestId, ...limitHeaders } }
    );
  }

  const rate = await getActiveRate();
  if (!rate || rate.paisePerHour <= 0) {
    await recordTranscriptionAudit({
      kind: "usage",
      outcome: "rejected",
      statusCode: 409,
      apiKeyLabel: label,
      requestId,
      callId,
      message: "no_rate_configured",
      payload: body,
    });
    return err(
      409,
      "no_rate_configured",
      "No active transcription rate. RD admin must set one before usage can be recorded.",
      requestId,
      limitHeaders
    );
  }

  const costPaise = costPaiseForSeconds(seconds, rate.paisePerHour);

  let row;
  try {
    row = await prisma.creditLedger.create({
      data: {
        kind: "usage",
        paise: -costPaise,
        seconds,
        callId,
        rateId: rate.id,
        note: label,
      },
    });
  } catch (e: unknown) {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") {
      const race = await prisma.creditLedger.findUnique({ where: { callId } });
      if (race) {
        const balancePaise = await getBalancePaise();
        await recordTranscriptionAudit({
          kind: "usage",
          outcome: "idempotent",
          statusCode: 200,
          apiKeyLabel: label,
          requestId,
          callId,
          message: `race won by ledger=${race.id}`,
        });
        return NextResponse.json(
          {
            ok: true,
            apiVersion: API_VERSION,
            requestId,
            ledgerId: race.id,
            costPaise: -race.paise,
            newBalancePaise: balancePaise,
            overdrawn: balancePaise < 0,
            idempotent: true,
          },
          { headers: { "X-Request-Id": requestId, ...limitHeaders } }
        );
      }
    }
    console.error(`[transcription/usage] ${requestId}`, e);
    await recordTranscriptionAudit({
      kind: "usage",
      outcome: "error",
      statusCode: 500,
      apiKeyLabel: label,
      requestId,
      callId,
      message: (e as Error)?.message ?? "insert failed",
      payload: body,
    });
    return err(500, "internal_error", "Failed to record usage.", requestId, limitHeaders);
  }

  const balancePaise = await getBalancePaise();
  await recordTranscriptionAudit({
    kind: "usage",
    outcome: "ok",
    statusCode: 200,
    apiKeyLabel: label,
    requestId,
    callId,
    message: `recorded ${seconds}s = ${costPaise}p; balance ${balancePaise}p`,
  });
  return NextResponse.json(
    {
      ok: true,
      apiVersion: API_VERSION,
      requestId,
      ledgerId: row.id,
      costPaise,
      newBalancePaise: balancePaise,
      overdrawn: balancePaise < 0,
      idempotent: false,
    },
    { headers: { "X-Request-Id": requestId, ...limitHeaders } }
  );
}
