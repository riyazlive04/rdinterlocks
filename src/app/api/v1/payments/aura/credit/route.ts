import { NextRequest, NextResponse } from "next/server";
import { randomUUID } from "crypto";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { getAuraPaymentConfig, verifyAuraSignature } from "@/lib/aura-payments";

// POST /api/v1/payments/aura/credit
//
// Auratel posts this after capturing a top-up payment through its own
// Razorpay account. We verify the HMAC, then write a `topup` ledger row
// keyed on Auratel's `paymentId` via `externalRef` (@unique) — a retry
// of the same payment id is a no-op, not a double credit.
//
// Signed header: X-Aura-Signature = hex(HMAC-SHA256(rawBody, sharedSecret)).
// Signed body:   { paymentId: string, paise: integer, at?: iso8601, note?: string }
//
// This endpoint does NOT reuse INTEGRATION_API_KEYS. The webhook secret is
// its own value (AURA_PAYMENT_WEBHOOK_SECRET) so a leaked integration key
// cannot credit the balance — a lead key should never cost money.

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const API_VERSION = "v1";
const MAX_BODY_BYTES = 8_000;
const MAX_PAISE = 500_000 * 100; // ₹5,00,000 sanity cap per payment

function err(status: number, code: string, message: string, requestId: string) {
  return NextResponse.json(
    { ok: false, apiVersion: API_VERSION, requestId, error: { code, message } },
    { status, headers: { "X-Request-Id": requestId } }
  );
}

export async function POST(req: NextRequest) {
  const requestId = req.headers.get("x-request-id")?.trim() || randomUUID();
  const cfg = getAuraPaymentConfig();
  if (!cfg.webhookSecret) {
    return err(503, "not_configured", "Aura payment webhook secret not set.", requestId);
  }

  const raw = await req.text();
  if (Buffer.byteLength(raw, "utf8") > MAX_BODY_BYTES) {
    return err(413, "payload_too_large", `Body exceeds ${MAX_BODY_BYTES} bytes.`, requestId);
  }

  const sig = req.headers.get("x-aura-signature") ?? "";
  if (!verifyAuraSignature(cfg.webhookSecret, raw, sig)) {
    return err(400, "bad_signature", "Signature did not verify.", requestId);
  }

  let body: { paymentId?: unknown; paise?: unknown; at?: unknown; note?: unknown };
  try {
    body = JSON.parse(raw);
  } catch {
    return err(400, "invalid_json", "Body is not valid JSON.", requestId);
  }

  const paymentId = typeof body.paymentId === "string" ? body.paymentId.trim() : "";
  const paise =
    typeof body.paise === "number" && Number.isFinite(body.paise) ? Math.floor(body.paise) : NaN;
  if (!paymentId) {
    return err(400, "invalid_payload", "`paymentId` is required.", requestId);
  }
  if (!Number.isFinite(paise) || paise <= 0 || paise > MAX_PAISE) {
    return err(
      400,
      "invalid_payload",
      `\`paise\` must be a positive integer up to ${MAX_PAISE}.`,
      requestId
    );
  }

  const note =
    typeof body.note === "string" && body.note.trim()
      ? `Aura ${paymentId} — ${body.note.trim().slice(0, 200)}`
      : `Aura ${paymentId}`;

  try {
    const row = await prisma.creditLedger.create({
      data: { kind: "topup", paise, externalRef: paymentId, note },
    });
    return NextResponse.json(
      { ok: true, apiVersion: API_VERSION, requestId, ledgerId: row.id },
      { headers: { "X-Request-Id": requestId } }
    );
  } catch (e) {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") {
      const existing = await prisma.creditLedger.findUnique({
        where: { externalRef: paymentId },
      });
      return NextResponse.json(
        {
          ok: true,
          apiVersion: API_VERSION,
          requestId,
          ledgerId: existing?.id,
          idempotent: true,
        },
        { headers: { "X-Request-Id": requestId } }
      );
    }
    console.error(`[payments/aura/credit] ${requestId}`, e);
    return err(500, "internal_error", "Failed to record credit.", requestId);
  }
}
