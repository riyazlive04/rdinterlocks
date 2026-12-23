import { NextRequest, NextResponse } from "next/server";
import { randomUUID } from "crypto";
import { authenticateApiRequest } from "@/lib/api-auth";
import {
  getActiveRate,
  getBalancePaise,
  getTranscriptionEnabled,
  MIN_SECONDS_FLOOR,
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

// GET /api/v1/transcription/quota
//
// Called by Aura (Auratel) BEFORE transcribing. Returns the current prepaid
// balance in paise, how many seconds that buys at the active rate, and
// whether Aura is allowed to proceed. On `allowed=false` Aura MUST NOT
// transcribe; it still imports the lead, without transcript fields.

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const API_VERSION = "v1";

function err(
  status: number,
  code: string,
  message: string,
  requestId: string,
  headers: Record<string, string> = {}
) {
  return NextResponse.json(
    { ok: false, apiVersion: API_VERSION, requestId, error: { code, message } },
    { status, headers: { "X-Request-Id": requestId, ...headers } }
  );
}

export async function GET(req: NextRequest) {
  const requestId = req.headers.get("x-request-id")?.trim() || randomUUID();
  const ip = clientIp(req.headers);

  // ─── 1. Per-IP throttle (cheapest rejection) ────────────────────────
  const ipLimit = rateLimit(
    `tx:ip:${ip}`,
    TRANSCRIPTION_LIMITS.perIpPerMinute(),
    MINUTE_MS
  );
  if (!ipLimit.ok) {
    await recordTranscriptionAudit({
      kind: "quota",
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

  // ─── 2. Authenticate ─────────────────────────────────────────────────
  const auth = authenticateApiRequest(req.headers);
  if (!auth.ok) {
    const failures = rateLimit(
      `tx:authfail:${ip}`,
      TRANSCRIPTION_LIMITS.authFailuresPer15Min(),
      FIFTEEN_MIN_MS
    );
    const status = auth.code === "not_configured" ? 500 : 401;
    await recordTranscriptionAudit({
      kind: "quota",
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
    return err(status, auth.code, auth.message, requestId);
  }

  // ─── 3. Per-key throttle ─────────────────────────────────────────────
  const keyLimit = rateLimit(
    `tx:key:${auth.identity.label}`,
    TRANSCRIPTION_LIMITS.perKeyPerMinute(),
    MINUTE_MS
  );
  if (!keyLimit.ok) {
    await recordTranscriptionAudit({
      kind: "quota",
      outcome: "throttled",
      statusCode: 429,
      apiKeyLabel: auth.identity.label,
      requestId,
      message: `per-key limit`,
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

  // ─── 4. Compute answer ───────────────────────────────────────────────
  const [rate, balancePaise, enabled] = await Promise.all([
    getActiveRate(),
    getBalancePaise(),
    getTranscriptionEnabled(),
  ]);

  // Admin switched transcription off in /credits: deny whatever the balance.
  if (!enabled) {
    await recordTranscriptionAudit({
      kind: "quota",
      outcome: "ok",
      statusCode: 200,
      apiKeyLabel: auth.identity.label,
      requestId,
      message: "transcription_off",
    });
    return NextResponse.json(
      {
        ok: true,
        apiVersion: API_VERSION,
        requestId,
        balancePaise,
        balanceSeconds: 0,
        ratePaisePerHour: rate?.paisePerHour ?? 0,
        minimumSeconds: MIN_SECONDS_FLOOR,
        allowed: false,
        reason: "transcription_off",
      },
      { headers: { "X-Request-Id": requestId, ...limitHeaders } }
    );
  }

  // No rate configured: fail closed. Aura has nothing to compute against.
  if (!rate || rate.paisePerHour <= 0) {
    await recordTranscriptionAudit({
      kind: "quota",
      outcome: "ok",
      statusCode: 200,
      apiKeyLabel: auth.identity.label,
      requestId,
      message: "no_rate_configured",
    });
    return NextResponse.json(
      {
        ok: true,
        apiVersion: API_VERSION,
        requestId,
        balancePaise,
        balanceSeconds: 0,
        ratePaisePerHour: 0,
        minimumSeconds: MIN_SECONDS_FLOOR,
        allowed: false,
        reason: "no_rate_configured",
      },
      { headers: { "X-Request-Id": requestId, ...limitHeaders } }
    );
  }

  const balanceSeconds =
    balancePaise > 0 ? Math.floor((balancePaise * 3600) / rate.paisePerHour) : 0;
  const allowed = balanceSeconds >= MIN_SECONDS_FLOOR;

  await recordTranscriptionAudit({
    kind: "quota",
    outcome: "ok",
    statusCode: 200,
    apiKeyLabel: auth.identity.label,
    requestId,
    message: allowed ? "allowed" : "below_minimum",
  });

  return NextResponse.json(
    {
      ok: true,
      apiVersion: API_VERSION,
      requestId,
      balancePaise,
      balanceSeconds,
      ratePaisePerHour: rate.paisePerHour,
      minimumSeconds: MIN_SECONDS_FLOOR,
      allowed,
      ...(allowed ? {} : { reason: "below_minimum" }),
    },
    { headers: { "X-Request-Id": requestId, ...limitHeaders } }
  );
}
