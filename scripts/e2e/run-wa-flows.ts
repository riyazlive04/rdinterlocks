/**
 * WhatsApp automation flows (build-docs/features/whatsapp-automation-flows.md):
 * event triggers and their stored context, field resolution per field, the
 * tick filling a template's placeholders, the "stop when won/lost" switch and
 * the save-time mapping check.
 * SAFETY: local DB only; WASI is stubbed; restores Settings.
 */
import { createHmac, randomUUID } from "crypto";
import { NextRequest } from "next/server";
import { tc, eq, ok, run } from "./harness";
import { prisma } from "@/lib/db";
import { triggerWaEvent, triggerWaEventSafely } from "@/lib/lead-stage";
import { resolveFlowValues, istDate } from "@/lib/wa-fields";
import { availableFields, fillParams, isAfterSale, markedSentStartsFlow, paramMapProblem } from "@/lib/wa-trigger";
import { syncLeadWonForQuotation } from "@/lib/quote";
import { extractInboundMessages, matchAutoReply } from "@/lib/whatsapp-inbound";

const url = process.env.DATABASE_URL ?? "";
if (!/@(localhost|127\.0\.0\.1|host\.docker\.internal)[:/]/.test(url) && process.env.E2E_ALLOW_REMOTE_DB !== "yes") {
  console.error("REFUSING TO RUN: DATABASE_URL is not local.");
  process.exit(2);
}

process.env.WASI_API_KEY = "e2e-wasi-key";
process.env.WASI_CLIENT_ID = "e2e-client";
process.env.WASI_BASE_URL = "https://wasi.test";
process.env.CRON_API_KEY = "e2e-cron-key";
process.env.WASI_WEBHOOK_SECRET = "e2e-webhook-secret";

type Call = { url: string; body: Record<string, unknown> };
let calls: Call[] = [];
const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
  const u = String(input);
  if (!u.startsWith("https://wasi.test/")) return realFetch(input as string, init);
  calls.push({ url: u, body: JSON.parse(String(init?.body ?? "{}")) });
  return new Response(JSON.stringify({ id: `hub.${randomUUID()}` }), { status: 200, headers: { "content-type": "application/json" } });
}) as typeof fetch;

const TAG = "E2E_WAF";
const uniq = () => `${TAG}_${randomUUID().slice(0, 8)}`;

async function makeLead() {
  return prisma.lead.create({
    data: { callId: uniq(), contactKey: String(9000000000 + Math.floor(Math.random() * 999999999)), customerName: "Ramesh", phoneNumber: "9876543210", notes: TAG },
  });
}

/** A quotation for 4,000 bricks of one size, ₹50,000 total, optionally with an order + delivery. */
async function makeQuotation(leadId: string, opts: { order?: boolean } = {}) {
  const [size, ctype] = await Promise.all([prisma.brickSize.findFirstOrThrow(), prisma.constructionType.findFirstOrThrow()]);
  const client = opts.order ? await prisma.client.create({ data: { name: uniq() } }) : null;
  const order = client ? await prisma.order.create({ data: { clientId: client.id } }) : null;
  const q = await prisma.quotation.create({
    data: {
      number: `${TAG}/${randomUUID().slice(0, 8)}`,
      financialYear: "2026-27",
      leadId,
      customerName: "Ramesh Kumar",
      total: 50000,
      validUntil: new Date("2026-12-14T00:00:00+05:30"),
      orderId: order?.id ?? null,
      items: { create: [{ brickSizeId: size.id, constructionTypeId: ctype.id, quantity: 4000, unitPrice: 12.5, total: 50000 }] },
    },
  });
  const delivery = order ? await prisma.delivery.create({ data: { orderId: order.id, date: new Date("2026-12-12T10:00:00+05:30") } }) : null;
  return { q, size, client, order, delivery };
}

async function makeTemplate(params: string[]) {
  return prisma.waTemplate.create({
    data: { name: `${TAG.toLowerCase()}_${randomUUID().slice(0, 8)}`, language: "ta", approved: true, params, body: params.map((p) => `{{${p}}}`).join(" x ") },
  });
}

async function makeFlow(opts: { triggerEvent?: string | null; stopOnWonLost?: boolean; params: string[]; paramMap?: object }) {
  const t = await makeTemplate(opts.params);
  return prisma.waSequence.create({
    data: {
      name: uniq(),
      triggerEvent: opts.triggerEvent ?? null,
      stopOnWonLost: opts.stopOnWonLost ?? true,
      steps: { create: [{ stepOrder: 1, delayMinutes: 0, templateId: t.id, paramMap: opts.paramMap ?? {} }] },
    },
    include: { steps: true },
  });
}

async function runTick() {
  const { POST } = await import("../../src/app/api/v1/whatsapp/tick/route");
  const res = await POST(new NextRequest("http://localhost/api/v1/whatsapp/tick", { method: "POST", headers: { authorization: "Bearer e2e-cron-key" } }));
  return res.json();
}

/** Only this case's enrollments are due, so other test data can't interfere. */
async function onlyDue(leadId: string) {
  await prisma.waEnrollment.updateMany({ where: { status: "active", leadId: { not: leadId } }, data: { nextRunAt: new Date(Date.now() + 86400000) } });
  await prisma.waEnrollment.updateMany({ where: { leadId }, data: { nextRunAt: new Date(Date.now() - 1000) } });
}

/** Post a signed (or deliberately mis-signed) delivery to the WASI webhook. */
async function postWasi(payload: unknown, secret = "e2e-webhook-secret") {
  const { POST } = await import("../../src/app/api/v1/whatsapp/wasi-webhook/route");
  const raw = JSON.stringify(payload);
  const sig = "sha256=" + createHmac("sha256", secret).update(raw).digest("hex");
  return POST(new NextRequest("http://localhost/api/v1/whatsapp/wasi-webhook", { method: "POST", body: raw, headers: { "x-wasi-signature-256": sig } }));
}

const rule = (o: Partial<{ id: string; matchType: string; keywords: string[]; sortOrder: number }>) => ({
  id: o.id ?? "r", matchType: o.matchType ?? "contains", keywords: o.keywords ?? [], replyText: "x", sortOrder: o.sortOrder ?? 0,
});

async function wonStage() {
  return prisma.leadStage.findFirstOrThrow({ where: { isWon: true } });
}

const cases = [
  tc("FLOW-01", "An event starts only the flows set to that event, remembering what started it", async () => {
    const onPay = await makeFlow({ triggerEvent: "payment_approved", params: [] });
    const onDelivery = await makeFlow({ triggerEvent: "delivery_done", params: [] });
    const lead = await makeLead();
    await triggerWaEvent(prisma, "payment_approved", lead.id, { quotationId: "q1", paymentId: "p1" });
    const e = await prisma.waEnrollment.findFirst({ where: { leadId: lead.id, sequenceId: onPay.id } });
    ok("the payment flow starts", !!e);
    const ctx = e?.context as { quotationId?: string; paymentId?: string } | null; // JSONB reorders keys
    eq("with the payment as its context", [ctx?.quotationId, ctx?.paymentId], ["q1", "p1"]);
    eq("the delivery flow does not", await prisma.waEnrollment.count({ where: { leadId: lead.id, sequenceId: onDelivery.id } }), 0);

    await prisma.waEnrollment.update({ where: { id: e!.id }, data: { status: "completed" } });
    await triggerWaEvent(prisma, "payment_approved", lead.id, { quotationId: "q1", paymentId: "p2" });
    const again = await prisma.waEnrollment.findUniqueOrThrow({ where: { id: e!.id } });
    eq("a second payment restarts it", again.status, "active");
    eq("about the new payment", (again.context as { paymentId: string }).paymentId, "p2");

    const optedOut = await makeLead();
    await prisma.lead.update({ where: { id: optedOut.id }, data: { whatsappOptOut: true } });
    await triggerWaEvent(prisma, "payment_approved", optedOut.id, {});
    eq("an opted-out lead is never enrolled", await prisma.waEnrollment.count({ where: { leadId: optedOut.id } }), 0);

    await triggerWaEventSafely("payment_approved", "no-such-lead", {});
    await triggerWaEventSafely("payment_approved", null, {});
    ok("a failed or lead-less trigger never throws into the business action", true);
  }),

  tc("FLOW-02", "Each field resolves from the record that started the flow", async () => {
    const lead = await makeLead();
    const { q, size, delivery } = await makeQuotation(lead.id, { order: true });
    const pay = await prisma.quotationPayment.create({ data: { quotationId: q.id, amount: 1000, status: "approved" } });

    const v = await resolveFlowValues(lead.id, { quotationId: q.id, paymentId: pay.id });
    eq("customer_name is the quotation's name", v.customer_name, "Ramesh Kumar");
    eq("quotation_number", v.quotation_number, q.number);
    eq("order_number is the quotation number", v.order_number, q.number);
    eq("brick_count, Indian grouping", v.brick_count, "4,000");
    eq("brick_details", v.brick_details, `${size.label} – 4,000 nos`);
    eq("valid_until in IST dd-mm-yyyy", v.valid_until, "14-12-2026");
    eq("balance_amount after the approved payment", v.balance_amount, "49,000");
    eq("amount_received", v.amount_received, "1,000");

    const d = await resolveFlowValues(lead.id, { deliveryId: delivery!.id });
    eq("delivery_date", d.delivery_date, "12-12-2026");
    eq("a delivery flow finds the quotation through its order", d.quotation_number, q.number);

    const s = await resolveFlowValues(lead.id, {});
    eq("a stage/manual flow uses the lead's latest quotation", s.quotation_number, q.number);
    const bare = await resolveFlowValues((await makeLead()).id, {});
    eq("a lead with no quotation has only its name", Object.keys(bare), ["customer_name"]);
    eq("istDate shifts UTC late evening to the next IST day", istDate(new Date("2026-12-11T20:00:00Z")), "12-12-2026");
  }),

  tc("FLOW-03", "The tick fills a payment flow's template from the payment, plus fixed text", async () => {
    const before = await prisma.settings.findUniqueOrThrow({ where: { id: "default" } });
    await prisma.settings.update({ where: { id: "default" }, data: { waQuietHoursStart: 9, waQuietHoursEnd: 9, waDailyCapPerLead: 10 } });
    try {
      const lead = await makeLead();
      await prisma.lead.update({ where: { id: lead.id }, data: { stageId: (await wonStage()).id } });
      const { q } = await makeQuotation(lead.id);
      const pay = await prisma.quotationPayment.create({ data: { quotationId: q.id, amount: 1000, status: "approved" } });
      const flow = await makeFlow({
        triggerEvent: "payment_approved",
        stopOnWonLost: false,
        params: ["customer_name", "order_number", "amount_received", "balance_amount", "support_phone"],
        paramMap: { support_phone: { text: "8667038427" } },
      });
      await triggerWaEvent(prisma, "payment_approved", lead.id, { quotationId: q.id, paymentId: pay.id });
      await onlyDue(lead.id);
      calls = [];
      const r = await runTick();
      eq("an after-sale flow sends to a won lead", r.results?.sent, 1);
      eq("with every placeholder filled", calls[0]?.body.params, {
        customer_name: "Ramesh Kumar",
        order_number: q.number,
        amount_received: "1,000",
        balance_amount: "49,000",
        support_phone: "8667038427",
      });
      const e = await prisma.waEnrollment.findFirstOrThrow({ where: { leadId: lead.id, sequenceId: flow.id } });
      eq("and the one-step flow completes", e.status, "completed");

      // A field whose record is gone refuses the send instead of a blank.
      await triggerWaEvent(prisma, "payment_approved", lead.id, { quotationId: q.id, paymentId: "deleted-payment" });
      await onlyDue(lead.id);
      calls = [];
      const r2 = await runTick();
      eq("a missing value is refused", r2.results?.refused, 1);
      eq("and WASI is not called", calls.length, 0);
    } finally {
      await prisma.settings.update({
        where: { id: "default" },
        data: { waQuietHoursStart: before.waQuietHoursStart, waQuietHoursEnd: before.waQuietHoursEnd, waDailyCapPerLead: before.waDailyCapPerLead },
      });
    }
  }),

  tc("FLOW-04", "\"Stop when won/lost\": sales flows stop on a win, after-sale flows keep going", async () => {
    const before = await prisma.settings.findUniqueOrThrow({ where: { id: "default" } });
    await prisma.settings.update({ where: { id: "default" }, data: { waQuietHoursStart: 9, waQuietHoursEnd: 9, waDailyCapPerLead: 10 } });
    try {
      const sales = await makeFlow({ triggerEvent: "quote_sent", stopOnWonLost: true, params: ["customer_name"] });
      const afterSale = await makeFlow({ triggerEvent: "quote_sent", stopOnWonLost: false, params: ["customer_name"] });
      const lead = await makeLead();
      await triggerWaEvent(prisma, "quote_sent", lead.id, {});
      await prisma.$transaction((tx) => syncLeadWonForQuotation(tx, lead.id));
      const status = async (sequenceId: string) =>
        (await prisma.waEnrollment.findFirstOrThrow({ where: { leadId: lead.id, sequenceId } })).status;
      eq("winning the lead stops the sales flow", await status(sales.id), "stopped");
      eq("but not the after-sale flow", await status(afterSale.id), "active");

      // The send gate agrees: a sales flow enrolled on a won lead is stopped at send time.
      await prisma.waEnrollment.updateMany({ where: { leadId: lead.id, sequenceId: sales.id }, data: { status: "active" } });
      await onlyDue(lead.id);
      calls = [];
      const r = await runTick();
      eq("the tick sends only the after-sale flow", r.results?.sent, 1);
      eq("and stops the sales one", r.results?.stopped, 1);
      eq("after-sale triggers are recognised", [isAfterSale("quote_accepted"), isAfterSale("payment_approved"), isAfterSale("delivery_done"), isAfterSale("quote_sent"), isAfterSale(null)], [true, true, true, false, false]);
    } finally {
      await prisma.settings.update({
        where: { id: "default" },
        data: { waQuietHoursStart: before.waQuietHoursStart, waQuietHoursEnd: before.waQuietHoursEnd, waDailyCapPerLead: before.waDailyCapPerLead },
      });
    }
  }),

  tc("FLOW-05", "Saving checks every placeholder can be filled for the flow's trigger", () => {
    eq("a placeholder named like a field maps itself", paramMapProblem(["customer_name", "quotation_number"], {}, null), null);
    ok("an unknown placeholder needs a choice", /Choose what fills \{\{support_phone\}\}/.test(paramMapProblem(["support_phone"], {}, null) ?? ""));
    eq("fixed text fills it", paramMapProblem(["support_phone"], { support_phone: { text: "8667038427" } }, null), null);
    ok("blank fixed text is refused", /Type the text/.test(paramMapProblem(["support_phone"], { support_phone: { text: "  " } }, null) ?? ""));
    ok("a payment field can't be used on a stage flow", /isn't available/.test(paramMapProblem(["amount_received"], {}, null) ?? ""));
    eq("but can on a payment flow", paramMapProblem(["amount_received"], {}, "payment_approved"), null);
    ok("delivery_date only on delivery flows", availableFields("delivery_done").includes("delivery_date") && !availableFields("payment_approved").includes("delivery_date"));
    eq(
      "fillParams uses the map, the field of the same name, then fixed text",
      fillParams(["customer_name", "x", "y"], { x: { field: "brick_count" }, y: { text: "hi" } }, { customer_name: "A", brick_count: "4,000" }),
      { customer_name: "A", x: "4,000", y: "hi" }
    );
  }),
  tc("BOT-01", "WASI deliveries yield the customer's messages, in Meta's shape or a flat envelope", () => {
    const meta = { entry: [{ changes: [{ value: { messages: [{ from: "919876543210", id: "wamid.1", timestamp: "1765500000", type: "text", text: { body: "Price?" } }] } }] }] };
    const [m] = extractInboundMessages(meta);
    eq("Meta shape: number, id and text", [m?.from, m?.id, m?.text], ["919876543210", "wamid.1", "Price?"]);
    eq("Meta shape: seconds timestamp", m?.at.toISOString(), new Date(1765500000 * 1000).toISOString());
    const flat = extractInboundMessages({ event: "message.received", data: { waba_id: "w", from: "919876543210", message_id: "m2", body: "விலை" } });
    eq("flat envelope", [flat[0]?.id, flat[0]?.text], ["m2", "விலை"]);
    const wrapped = extractInboundMessages({ event: "message.received", data: { value: meta.entry[0].changes[0].value } });
    eq("a forwarded Meta value inside data", wrapped[0]?.id, "wamid.1");
    eq("a status event yields nothing", extractInboundMessages({ event: "message.status", data: { from: "9198", id: "x" } }).length, 0);
    eq("our own outgoing echo yields nothing", extractInboundMessages({ data: { from: "9198", id: "x", from_me: true } }).length, 0);
    const noId = { data: { from: "919876543210", text: "hi" } };
    eq("no id: the same payload gets the same stable id", extractInboundMessages(noId)[0]?.id, extractInboundMessages(noId)[0]?.id);
    eq("garbage yields nothing", [extractInboundMessages(null).length, extractInboundMessages("x").length, extractInboundMessages({}).length], [0, 0, 0]);
  }),

  tc("BOT-02", "The first matching keyword rule answers; 'any message' is only the fallback", () => {
    const any = rule({ id: "any", matchType: "any", sortOrder: 0 });
    const price = rule({ id: "price", keywords: ["price", "விலை"], sortOrder: 10 });
    const hi = rule({ id: "hi", matchType: "exact", keywords: ["Hi"], sortOrder: 20 });
    const rules = [any, price, hi];
    eq("contains, any case", matchAutoReply(rules, "What is the PRICE for 8 inch?")?.id, "price");
    eq("Tamil keyword", matchAutoReply(rules, "8 இன்ச் விலை என்ன")?.id, "price");
    eq("exact needs the whole message", [matchAutoReply(rules, " hi ")?.id, matchAutoReply(rules, "hi there")?.id], ["hi", "any"]);
    eq("anything else falls back, even ordered first", matchAutoReply(rules, "location?")?.id, "any");
    eq("no fallback, no match", matchAutoReply([price], "location?"), null);
    eq("an empty message (a photo) only matches the fallback", [matchAutoReply([price], ""), matchAutoReply(rules, "")?.id], [null, "any"]);
    eq("lower order wins between keyword rules", matchAutoReply([rule({ id: "b", keywords: ["rate"], sortOrder: 5 }), rule({ id: "a", keywords: ["rate"], sortOrder: 1 })], "rate")?.id, "a");
  }),

  tc("BOT-03", "The WASI webhook records the reply, stops flows and answers once per rule", async () => {
    const lead = await makeLead();
    const flow = await makeFlow({ triggerEvent: "quote_sent", params: [] });
    await triggerWaEvent(prisma, "quote_sent", lead.id, {});
    const r = await prisma.waAutoReply.create({ data: { name: uniq(), matchType: "contains", keywords: ["price"], replyText: "Our team will call you with today's rates." } });
    const msg = (id: string, text: string) => ({ event: "message.received", data: { from: "919876543210", message_id: id, body: text } });
    // The lead's number is shared with other test leads, so key the match on this lead's own contactKey.
    await prisma.lead.update({ where: { id: lead.id }, data: { contactKey: "9876500001", phoneNumber: "9876500001" } });
    const mine = (id: string, text: string) => ({ ...msg(id, text), data: { ...msg(id, text).data, from: "919876500001" } });

    eq("a bad signature is refused", (await postWasi(mine(uniq(), "price?"), "wrong")).status, 401);
    eq("and records nothing", await prisma.waMessage.count({ where: { leadId: lead.id } }), 0);

    calls = [];
    const id1 = uniq();
    eq("a signed delivery is accepted", (await postWasi(mine(id1, "Price for 8 inch?"))).status, 200);
    eq("the reply is recorded", await prisma.waMessage.count({ where: { leadId: lead.id, direction: "in", waMessageId: id1 } }), 1);
    eq("the running flow stops (a person takes over)", (await prisma.waEnrollment.findFirstOrThrow({ where: { leadId: lead.id, sequenceId: flow.id } })).stopReason, "replied");
    eq("the rule's answer goes out as text", [calls[0]?.body.type, calls[0]?.body.body, calls[0]?.body.to], ["text", r.replyText, "919876500001"]);
    eq("and is logged against the rule", await prisma.waMessage.count({ where: { leadId: lead.id, direction: "out", autoReplyId: r.id } }), 1);

    calls = [];
    await postWasi(mine(id1, "Price for 8 inch?"));
    eq("a redelivery is ignored", calls.length, 0);
    await postWasi(mine(uniq(), "price again?"));
    eq("the same rule doesn't answer twice within 12 h", calls.length, 0);

    await postWasi(mine(uniq(), "STOP"));
    eq("STOP opts the lead out", (await prisma.lead.findUniqueOrThrow({ where: { id: lead.id } })).whatsappOptOut, true);
    eq("and gets no chatbot answer", calls.length, 0);

    eq("an unknown number is accepted without a lead or reply", (await postWasi({ event: "message.received", data: { from: "910000000001", message_id: uniq(), body: "price" } })).status, 200);
    eq("(nothing sent)", calls.length, 0);
  }),

  // The exact envelope WASI's forwardRunner.js posts for message.received
  // (Wasi/server/src/routes/metaWebhook.js), so the live route reads it as built.
  tc("BOT-04", "WASI's real message.received envelope is read and acted on", async () => {
    const wasi = (id: string, waId: string, body: string) => ({
      event: "message.received",
      data: {
        chat_id: randomUUID(), message_id: id, message_type: "text",
        contact: { wa_id: waId, name: "Ramesh" },
        message: { body, sent_at: "2026-12-14T10:15:00.000Z", media_id: null, media_mime_type: null, media_filename: null, created_at: "2026-12-14T10:15:01.000Z" },
        waba_id: "1234567890", enqueued_at: "2026-12-14T10:15:01.500Z",
      },
    });
    const [m] = extractInboundMessages(wasi("wamid.X1", "919876543210", "விலை என்ன?"));
    eq("sender, id, text and the WhatsApp send time", [m?.from, m?.id, m?.text, m?.at.toISOString()], ["919876543210", "wamid.X1", "விலை என்ன?", "2026-12-14T10:15:00.000Z"]);

    const lead = await makeLead();
    await prisma.lead.update({ where: { id: lead.id }, data: { contactKey: "9876500002", phoneNumber: "9876500002" } });
    const flow = await makeFlow({ triggerEvent: "quote_sent", params: [] });
    await triggerWaEvent(prisma, "quote_sent", lead.id, {});
    eq("accepted", (await postWasi(wasi(uniq(), "919876500002", "ok thanks"))).status, 200);
    eq("a reply stops the running flow", (await prisma.waEnrollment.findFirstOrThrow({ where: { leadId: lead.id, sequenceId: flow.id } })).stopReason, "replied");
    await postWasi(wasi(uniq(), "919876500002", "நிறுத்து"));
    eq("Tamil STOP opts the lead out", (await prisma.lead.findUniqueOrThrow({ where: { id: lead.id } })).whatsappOptOut, true);
  }),

  tc("FLOW-06", "\"Mark as sent\" with WhatsApp starts the quotation-sent flows; other channels don't", async () => {
    eq("rule per channel", [
      markedSentStartsFlow("whatsapp", "lead1"), markedSentStartsFlow("print", "lead1"),
      markedSentStartsFlow("email", "lead1"), markedSentStartsFlow("other", "lead1"), markedSentStartsFlow("whatsapp", null),
    ], [true, false, false, false, false]);
    // What markQuotationSent then runs for a WhatsApp mark:
    const lead = await makeLead();
    const { q } = await makeQuotation(lead.id);
    const flow = await makeFlow({ triggerEvent: "quote_sent", params: [] });
    await triggerWaEventSafely("quote_sent", lead.id, { quotationId: q.id });
    const e = await prisma.waEnrollment.findFirstOrThrow({ where: { leadId: lead.id, sequenceId: flow.id } });
    eq("the lead is enrolled, remembering the quotation", [e.status, (e.context as { quotationId?: string })?.quotationId], ["active", q.id]);
  }),
];

run("WhatsApp automation flows", cases)
  .finally(async () => {
    const leads = await prisma.lead.findMany({ where: { notes: TAG }, select: { id: true } });
    const ids = leads.map((l) => l.id);
    await prisma.waMessage.deleteMany({ where: { leadId: { in: ids } } });
    await prisma.waEnrollment.deleteMany({ where: { OR: [{ leadId: { in: ids } }, { sequence: { name: { startsWith: TAG } } }] } });
    await prisma.waSequence.deleteMany({ where: { name: { startsWith: TAG } } });
    await prisma.waTemplate.deleteMany({ where: { name: { startsWith: TAG.toLowerCase() } } });
    await prisma.waAutoReply.deleteMany({ where: { name: { startsWith: TAG } } });
    const quotes = await prisma.quotation.findMany({ where: { number: { startsWith: TAG } }, select: { id: true, orderId: true } });
    await prisma.quotationPayment.deleteMany({ where: { quotationId: { in: quotes.map((q) => q.id) } } });
    await prisma.quotation.deleteMany({ where: { id: { in: quotes.map((q) => q.id) } } });
    await prisma.order.deleteMany({ where: { client: { name: { startsWith: TAG } } } });
    await prisma.client.deleteMany({ where: { name: { startsWith: TAG } } });
    await prisma.leadStageHistory.deleteMany({ where: { leadId: { in: ids } } });
    await prisma.lead.deleteMany({ where: { id: { in: ids } } });
    await prisma.$disconnect();
  });
