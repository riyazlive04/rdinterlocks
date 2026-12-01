import { createHmac, timingSafeEqual } from "crypto";

// Payments go through AURATEL's Razorpay account, not RD's. RD does not
// hold a Razorpay merchant account or any Razorpay secret. The flow:
//
//   1. Admin enters an amount on /credits and submits a plain form that
//      redirects to AURA_PAYMENT_URL with the rupees as a form field.
//   2. Auratel opens Razorpay Standard Checkout with its own keys,
//      collects the money, and on capture posts a signed webhook to
//      POST /api/v1/payments/aura/credit on RD.
//   3. RD verifies the HMAC, writes a `topup` ledger row keyed on the
//      Razorpay payment id via `externalRef`, and that is the credit.
//
// The browser return from Auratel to /credits is informational only —
// the webhook is the authoritative credit path, so a closed tab or
// flaky Wi-Fi mid-redirect never loses a top-up.

export type AuraPaymentConfig = {
  /** URL to redirect the admin to for payment. Auratel owns this page. */
  paymentUrl: string | null;
  /** Shared secret Auratel signs its /credit webhook body with. */
  webhookSecret: string | null;
};

export function getAuraPaymentConfig(): AuraPaymentConfig {
  return {
    paymentUrl: process.env.AURA_PAYMENT_URL?.trim() || null,
    webhookSecret: process.env.AURA_PAYMENT_WEBHOOK_SECRET?.trim() || null,
  };
}

/** Verify an Auratel-signed webhook: HMAC-SHA256 over the raw request body. */
export function verifyAuraSignature(
  secret: string | null,
  rawBody: string,
  presentedHex: string
): boolean {
  if (!secret) return false;
  if (!presentedHex) return false;
  const expected = createHmac("sha256", secret).update(rawBody).digest("hex");
  const a = Buffer.from(expected, "hex");
  const b = Buffer.from(presentedHex, "hex");
  if (a.length === 0 || a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

// ─── Signed redirect intent ───────────────────────────────────────────
//
// The admin's redirect to Auratel's pay page carries the rupee amount in
// plain query — anyone who opens DevTools can tamper with it. Alone that
// is Auratel's problem (their session gates who can pay), but if Auratel
// cares to pin RD's requested amount they can verify a short-lived HMAC
// over `rupees|expiresAtMs`. The intent is NOT required; it is advisory.
//
// Default lifetime: 10 minutes — long enough to redirect, authenticate on
// Auratel, and start checkout; short enough that a stale link doesn't
// leak the amount a month later.

const INTENT_TTL_MS = 10 * 60_000;

export type PaymentIntent = {
  rupees: number;
  exp: number; // epoch ms
  sig: string; // hex HMAC
};

export function signPaymentIntent(
  secret: string,
  rupees: number,
  now: number = Date.now()
): PaymentIntent {
  const exp = now + INTENT_TTL_MS;
  const sig = createHmac("sha256", secret).update(`${rupees}|${exp}`).digest("hex");
  return { rupees, exp, sig };
}

/** Verify a signed intent. Used only on Auratel's side, exported for tests here. */
export function verifyPaymentIntent(
  secret: string | null,
  intent: { rupees: number; exp: number; sig: string },
  now: number = Date.now()
): boolean {
  if (!secret) return false;
  if (!Number.isFinite(intent.rupees) || intent.rupees <= 0) return false;
  if (!Number.isFinite(intent.exp) || intent.exp < now) return false;
  const expected = createHmac("sha256", secret)
    .update(`${intent.rupees}|${intent.exp}`)
    .digest("hex");
  const a = Buffer.from(expected, "hex");
  const b = Buffer.from(intent.sig, "hex");
  if (a.length === 0 || a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}
