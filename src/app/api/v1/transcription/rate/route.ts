import { NextRequest, NextResponse } from "next/server";
import { randomUUID } from "crypto";
import { prisma } from "@/lib/db";
import { getAuraPaymentConfig, verifyAuraSignature } from "@/lib/aura-payments";

// POST /api/v1/transcription/rate
//
// Auratel sets the price RD pays per audio-hour. RD's admin cannot change it.
// Signed exactly like the credit webhook — X-Aura-Signature = hex(HMAC-SHA256(
// rawBody, AURA_PAYMENT_WEBHOOK_SECRET)) — because the rate moves money, so the
// integration bearer alone must not be able to change it.
//
// Body: { paisePerHour: integer, at: iso8601 }
//   `at` is when the rate takes effect; it must be within 5 minutes of RD's
//   clock (replay window) and newer than the latest rate (an old signed request
//   can't roll the price back). Re-posting the current price is a no-op.

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const API_VERSION = "v1";
const MAX_BODY_BYTES = 2_000;
const MAX_PAISE_PER_HOUR = 100_000; // ₹1,000/hr — typo guard; current price is ₹39 (3900)
const CLOCK_WINDOW_MS = 5 * 60_000;

function err(status: number, code: string, message: string, requestId: string) {
  return NextResponse.json(
    { ok: false, apiVersion: API_VERSION, requestId, error: { code, message } },
    { status, headers: { "X-Request-Id": requestId } }
  );
}

function ok(requestId: string, rate: { id: string; paisePerHour: number; effectiveAt: Date }, idempotent: boolean) {
  return NextResponse.json(
    {
      ok: true,
      apiVersion: API_VERSION,
      requestId,
      rateId: rate.id,
      paisePerHour: rate.paisePerHour,
      effectiveAt: rate.effectiveAt.toISOString(),
      idempotent,
    },
    { headers: { "X-Request-Id": requestId } }
  );
}

export async function POST(req: NextRequest) {
  const requestId = req.headers.get("x-request-id")?.trim() || randomUUID();
  const cfg = getAuraPaymentConfig();
  if (!cfg.webhookSecret) {
    return err(503, "not_configured", "Aura webhook secret not set.", requestId);
  }

  const raw = await req.text();
  if (Buffer.byteLength(raw, "utf8") > MAX_BODY_BYTES) {
    return err(413, "payload_too_large", `Body exceeds ${MAX_BODY_BYTES} bytes.`, requestId);
  }
  if (!verifyAuraSignature(cfg.webhookSecret, raw, req.headers.get("x-aura-signature") ?? "")) {
    return err(400, "bad_signature", "Signature did not verify.", requestId);
  }

  let body: { paisePerHour?: unknown; at?: unknown };
  try {
    body = JSON.parse(raw);
  } catch {
    return err(400, "invalid_json", "Body is not valid JSON.", requestId);
  }

  const paisePerHour = body.paisePerHour;
  if (
    typeof paisePerHour !== "number" ||
    !Number.isInteger(paisePerHour) ||
    paisePerHour <= 0 ||
    paisePerHour > MAX_PAISE_PER_HOUR
  ) {
    return err(
      400,
      "invalid_payload",
      `\`paisePerHour\` must be an integer from 1 to ${MAX_PAISE_PER_HOUR}.`,
      requestId
    );
  }
  const atMs = typeof body.at === "string" ? Date.parse(body.at) : NaN;
  if (!Number.isFinite(atMs) || Math.abs(atMs - Date.now()) > CLOCK_WINDOW_MS) {
    return err(
      400,
      "invalid_payload",
      "`at` must be an ISO-8601 time within 5 minutes of the server clock.",
      requestId
    );
  }

  const latest = await prisma.transcriptionRate.findFirst({ orderBy: { effectiveAt: "desc" } });
  if (latest && latest.paisePerHour === paisePerHour) return ok(requestId, latest, true);
  if (latest && atMs <= latest.effectiveAt.getTime()) {
    return err(
      409,
      "stale_rate",
      `A newer rate (effective ${latest.effectiveAt.toISOString()}) already exists.`,
      requestId
    );
  }

  const row = await prisma.transcriptionRate.create({
    data: { paisePerHour, effectiveAt: new Date(atMs), note: "Set by Auratel" },
  });
  return ok(requestId, row, false);
}
