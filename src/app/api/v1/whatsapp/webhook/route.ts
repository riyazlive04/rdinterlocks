import { NextRequest, NextResponse } from "next/server";
import { Prisma } from "@prisma/client";
import { verifyChallenge, verifySignature } from "@/lib/meta-webhook";
import { prisma } from "@/lib/db";
import { handleInboundMessage } from "@/lib/whatsapp-receive";

// GET/POST /api/v1/whatsapp/webhook
//
// Inbound WhatsApp Cloud API webhook — customer replies and delivery/read/
// failed status callbacks for messages we sent. Same GET challenge and
// X-Hub-Signature-256 verification as the Meta Lead Ads webhook (both use
// Meta's identical subscription protocol — see lib/meta-webhook.ts).
//
// Replies are handled by lib/whatsapp-receive.ts, shared with the WASI webhook.
//
// Always returns 200 once persistence was attempted, so a transient failure
// (or a signature Meta itself won't retry successfully) never triggers a
// retry storm — matching the Lead Ads webhook's contract.

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const result = verifyChallenge(req.nextUrl.searchParams, process.env.META_VERIFY_TOKEN);
  if (!result.ok) {
    console.warn(`[whatsapp/webhook] challenge rejected: ${result.reason}`);
    return NextResponse.json({ error: result.reason }, { status: 403 });
  }
  return new NextResponse(result.challenge, { status: 200 });
}

type WaMessageIn = { from?: string; id?: string; timestamp?: string; type?: string; text?: { body?: string } };
type WaStatus = { id?: string; status?: string; timestamp?: string; errors?: unknown };
type WaChangeValue = { messages?: WaMessageIn[]; statuses?: WaStatus[] };
type WaWebhookBody = { object?: string; entry?: Array<{ changes?: Array<{ field?: string; value?: WaChangeValue }> }> };

async function handleMetaMessage(m: WaMessageIn) {
  if (!m.from || !m.id) return;
  await handleInboundMessage(
    {
      from: m.from,
      id: m.id,
      text: m.type === "text" ? (m.text?.body ?? "") : "",
      at: m.timestamp ? new Date(Number(m.timestamp) * 1000) : new Date(),
    },
    // Chatbot replies go out through WASI and answer WASI's own webhook.
    { autoReply: false }
  );
}

async function handleStatus(s: WaStatus) {
  if (!s.id || !s.status) return;
  await prisma.waMessage.updateMany({
    where: { waMessageId: s.id },
    data: {
      status: s.status,
      statusAt: s.timestamp ? new Date(Number(s.timestamp) * 1000) : new Date(),
      ...(s.errors ? { apiResponse: { statusCallback: s } as Prisma.InputJsonValue } : {}),
    },
  });
}

export async function POST(req: NextRequest) {
  // Raw body is mandatory — same reasoning as the Lead Ads webhook.
  const rawBody = await req.text();

  const sig = verifySignature(rawBody, req.headers.get("x-hub-signature-256"), process.env.META_APP_SECRET);
  if (!sig.ok) {
    console.warn(`[whatsapp/webhook] signature rejected: ${sig.reason}`);
    return NextResponse.json({ ok: false }, { status: 200 });
  }

  let body: WaWebhookBody;
  try {
    body = JSON.parse(rawBody) as WaWebhookBody;
  } catch {
    return NextResponse.json({ ok: false }, { status: 200 });
  }

  for (const entry of body.entry ?? []) {
    for (const change of entry.changes ?? []) {
      if (change.field !== "messages") continue;
      const value = change.value;
      for (const m of value?.messages ?? []) {
        try {
          await handleMetaMessage(m);
        } catch (e) {
          console.error("[whatsapp/webhook] inbound message handling failed", e);
        }
      }
      for (const s of value?.statuses ?? []) {
        try {
          await handleStatus(s);
        } catch (e) {
          console.error("[whatsapp/webhook] status handling failed", e);
        }
      }
    }
  }

  return NextResponse.json({ ok: true }, { status: 200 });
}
