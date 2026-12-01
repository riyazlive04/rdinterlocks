import { NextRequest, NextResponse } from "next/server";
import { requireAdmin } from "@/lib/auth";
import { getAuraPaymentConfig, signPaymentIntent } from "@/lib/aura-payments";

// POST /credits/pay   (form target from /credits)
//
// Signs a short-lived intent over the rupee amount, then 303s the admin to
// Auratel's hosted pay page. The intent lets Auratel refuse a tampered
// amount, though their own session gate is what actually protects the
// transaction — the intent is advisory, not a gate on RD's side.

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  await requireAdmin();
  const cfg = getAuraPaymentConfig();
  if (!cfg.paymentUrl) {
    return NextResponse.json(
      { ok: false, error: "AURA_PAYMENT_URL is not set." },
      { status: 503 }
    );
  }

  const fd = await req.formData();
  const rupees = Math.floor(Number(fd.get("rupees")));
  if (!Number.isFinite(rupees) || rupees <= 0 || rupees > 500_000) {
    return NextResponse.json(
      { ok: false, error: "Amount must be a whole number between ₹1 and ₹5,00,000." },
      { status: 400 }
    );
  }

  const url = new URL(cfg.paymentUrl);
  url.searchParams.set("rupees", String(rupees));
  // The webhook secret doubles as the intent secret — no second shared value
  // to rotate. If it is unset the redirect still works; Aura just can't check
  // the intent, which falls back to their session gate.
  if (cfg.webhookSecret) {
    const intent = signPaymentIntent(cfg.webhookSecret, rupees);
    url.searchParams.set("exp", String(intent.exp));
    url.searchParams.set("sig", intent.sig);
  }

  return NextResponse.redirect(url.toString(), { status: 303 });
}
