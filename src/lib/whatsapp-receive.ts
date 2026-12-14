import { Prisma } from "@prisma/client";
import { prisma } from "./db";
import { normalizePhoneKey } from "./leads-import";
import { isStopMessage, matchAutoReply, type InboundMessage } from "./whatsapp-inbound";
import { sendWaAutoReply } from "./whatsapp-send";

// One customer message, from either webhook (Meta direct or WASI): record it,
// honour STOP, end running flows (a human takes over from a reply), and answer
// it with the first matching chatbot rule.
//
// A message is matched to a Lead via contactKey — the same digits-only phone
// normalization leads-import.ts uses, so a WhatsApp number and a call/form
// number resolve to the same contact. Unknown numbers are logged, not stored:
// creating leads from any sender is a separate decision.

export async function handleInboundMessage(
  m: InboundMessage,
  opts: { autoReply: boolean }
): Promise<"recorded" | "duplicate" | "unknown_contact"> {
  const contactKey = normalizePhoneKey(m.from);
  const lead = contactKey ? await prisma.lead.findUnique({ where: { contactKey } }) : null;
  if (!lead) {
    console.warn(`[whatsapp] inbound message from unrecognised contact ${contactKey || "(no number)"}`);
    return "unknown_contact";
  }

  try {
    await prisma.waMessage.create({
      data: {
        leadId: lead.id,
        direction: "in",
        waMessageId: m.id,
        status: "received",
        body: m.text.slice(0, 1000),
        sentAt: m.at,
      },
    });
  } catch (e) {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") return "duplicate"; // redelivery
    throw e;
  }

  const stop = isStopMessage(m.text);
  await prisma.lead.update({
    where: { id: lead.id },
    data: { lastInboundAt: new Date(), ...(stop ? { whatsappOptOut: true } : {}) },
  });

  // Any reply — STOP or otherwise — means nurturing has done its job: the
  // lead is either engaged (a human should take it from here) or has
  // explicitly asked to be left alone.
  await prisma.waEnrollment.updateMany({
    where: { leadId: lead.id, status: "active" },
    data: { status: "stopped", stopReason: stop ? "opt_out" : "replied" },
  });

  if (opts.autoReply && !stop) {
    const rules = await prisma.waAutoReply.findMany({ where: { active: true } });
    const rule = matchAutoReply(rules, m.text);
    if (rule) {
      const r = await sendWaAutoReply(lead.id, rule);
      if (r.kind === "failed")
        console.error(`[whatsapp] auto-reply "${rule.name}" to lead ${lead.id} failed: ${r.reason}`);
    }
  }
  return "recorded";
}
