import { NextRequest, NextResponse } from "next/server";
import { verifySignature } from "@/lib/meta-webhook";
import { extractInboundMessages } from "@/lib/whatsapp-inbound";
import { handleInboundMessage } from "@/lib/whatsapp-receive";

// POST /api/v1/whatsapp/wasi-webhook
//
// Events WASI forwards from the client's WhatsApp number (set up in WASI's
// client settings with event "message.received"). Signed
// x-wasi-signature-256: sha256=<HMAC-SHA256 of the raw body> with the
// per-client secret in WASI_WEBHOOK_SECRET — the same scheme as Meta's
// X-Hub-Signature-256, so the same verifier is used. Fails closed when the
// secret is unset.
//
// Always 200 once the signature is checked, so WASI never retry-storms a
// payload this route can't use.

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  const rawBody = await req.text();
  const sig = verifySignature(rawBody, req.headers.get("x-wasi-signature-256"), process.env.WASI_WEBHOOK_SECRET);
  if (!sig.ok) {
    console.warn(`[whatsapp/wasi-webhook] signature rejected: ${sig.reason}`);
    return NextResponse.json({ ok: false }, { status: 401 });
  }

  let payload: unknown;
  try {
    payload = JSON.parse(rawBody);
  } catch {
    return NextResponse.json({ ok: false }, { status: 200 });
  }

  const messages = extractInboundMessages(payload);
  if (messages.length === 0 && typeof payload === "object" && payload !== null) {
    // Key names only — never the body, which carries customer numbers and text.
    console.info(`[whatsapp/wasi-webhook] no customer message in delivery; keys: ${Object.keys(payload).join(",")}`);
  }
  for (const m of messages) {
    try {
      await handleInboundMessage(m, { autoReply: true });
    } catch (e) {
      console.error("[whatsapp/wasi-webhook] inbound message handling failed", e);
    }
  }
  return NextResponse.json({ ok: true }, { status: 200 });
}
