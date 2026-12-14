import { prisma } from "./db";
import { formatNumber } from "./format";

// Resolves FLOW_FIELDS (lib/wa-trigger.ts) to real values for one send, from
// the record that started the flow (WaEnrollment.context). Values are read at
// send time, so a quotation revised or paid since enrolment shows its current
// state. A field whose record is missing resolves to "" and the send is then
// refused by sendWaMessage rather than going out with a blank.

export type FlowContext = { quotationId?: string; paymentId?: string; deliveryId?: string };

const IST_OFFSET_MS = 5.5 * 3600_000;

/** dd-mm-yyyy in IST — how the quotation itself prints dates. */
export function istDate(d: Date): string {
  const [y, m, day] = new Date(d.getTime() + IST_OFFSET_MS).toISOString().slice(0, 10).split("-");
  return `${day}-${m}-${y}`;
}

export async function resolveFlowValues(leadId: string, context: FlowContext | null): Promise<Record<string, string>> {
  const ctx = context ?? {};
  const lead = await prisma.lead.findUnique({ where: { id: leadId }, select: { customerName: true } });
  const delivery = ctx.deliveryId
    ? await prisma.delivery.findUnique({
        where: { id: ctx.deliveryId },
        select: { date: true, order: { select: { quotation: { select: { id: true } } } } },
      })
    : null;

  // Stage and manual flows carry no quotation, so they use the lead's latest
  // live one — what a "Quoted" follow-up is about.
  const quotationId = ctx.quotationId ?? delivery?.order.quotation?.id;
  const quotation = await prisma.quotation.findFirst({
    where: quotationId ? { id: quotationId } : { leadId, supersededById: null },
    orderBy: { createdAt: "desc" },
    include: {
      items: { select: { quantity: true, brickSize: { select: { label: true } } } },
      payments: { where: { status: "approved" }, select: { amount: true } },
    },
  });
  const payment = ctx.paymentId
    ? await prisma.quotationPayment.findUnique({ where: { id: ctx.paymentId }, select: { amount: true } })
    : null;

  const values: Record<string, string> = { customer_name: quotation?.customerName || lead?.customerName || "" };
  if (quotation) {
    const paid = quotation.payments.reduce((s, p) => s + p.amount, 0);
    Object.assign(values, {
      quotation_number: quotation.number,
      order_number: quotation.number,
      brick_count: formatNumber(quotation.items.reduce((s, it) => s + it.quantity, 0)),
      brick_details: quotation.items.map((it) => `${it.brickSize.label} – ${formatNumber(it.quantity)} nos`).join(", "),
      valid_until: quotation.validUntil ? istDate(quotation.validUntil) : "",
      balance_amount: formatNumber(Math.max(0, Math.round(quotation.total - paid))),
    });
  }
  if (payment) values.amount_received = formatNumber(Math.round(payment.amount));
  if (delivery) values.delivery_date = istDate(delivery.date);
  return values;
}
