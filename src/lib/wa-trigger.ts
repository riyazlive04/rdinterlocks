// Flow triggers and fillable fields, shared by the flow builder (client) and
// its server actions / the tick. No database code here.

/** Business events that can start a flow (WaSequence.triggerEvent). */
export const FLOW_EVENTS = [
  { key: "quote_sent", label: "Quotation sent on WhatsApp" },
  { key: "quote_accepted", label: "Quotation accepted (order created)" },
  { key: "payment_approved", label: "Payment approved" },
  { key: "delivery_done", label: "Delivery marked done" },
] as const;
export type FlowEvent = (typeof FLOW_EVENTS)[number]["key"];

/** The trigger picker's value for an event, alongside stage ids and "" (manual). */
export const EVENT_PREFIX = "event:";

export function isFlowEvent(key: string): key is FlowEvent {
  return FLOW_EVENTS.some((e) => e.key === key);
}

/** The lead is already won when these fire, so "stop when won/lost" can't apply to their flows. */
/**
 * "Mark as sent" with WhatsApp chosen means staff sent the quotation by hand in
 * WhatsApp, so it starts the same "quotation sent" flows as the Send button.
 * Printed / email / other don't: the flow follows up on WhatsApp what the
 * customer already got there.
 */
export function markedSentStartsFlow(channel: string, leadId: string | null): leadId is string {
  return channel === "whatsapp" && !!leadId;
}

export function isAfterSale(triggerEvent: string | null): boolean {
  return triggerEvent === "quote_accepted" || triggerEvent === "payment_approved" || triggerEvent === "delivery_done";
}

/** Records a field can be read from. Stage/manual flows use the lead's latest quotation. */
type Source = "lead" | "quotation" | "payment" | "delivery";

export const FLOW_FIELDS: ReadonlyArray<{ key: string; label: string; sample: string; source: Source }> = [
  { key: "customer_name", label: "Customer name", sample: "ரமேஷ்", source: "lead" },
  { key: "quotation_number", label: "Quotation number", sample: "RD/Q/2026-27/0012", source: "quotation" },
  { key: "order_number", label: "Order number (the quotation number)", sample: "RD/Q/2026-27/0012", source: "quotation" },
  { key: "brick_count", label: "Total bricks", sample: "4,000", source: "quotation" },
  { key: "brick_details", label: "Bricks ordered (size – qty)", sample: '8" – 4,000 nos', source: "quotation" },
  { key: "valid_until", label: "Quotation valid until", sample: "14-12-2026", source: "quotation" },
  { key: "balance_amount", label: "Balance due", sample: "50,000", source: "quotation" },
  { key: "amount_received", label: "Payment amount", sample: "1,000", source: "payment" },
  { key: "delivery_date", label: "Delivery date", sample: "12-12-2026", source: "delivery" },
];

/** Which fields a flow can fill, given what started it. */
export function availableFields(triggerEvent: string | null): string[] {
  const sources = new Set<Source>(["lead", "quotation"]);
  if (triggerEvent === "payment_approved") sources.add("payment");
  if (triggerEvent === "delivery_done") sources.add("delivery");
  return FLOW_FIELDS.filter((f) => sources.has(f.source)).map((f) => f.key);
}

export type ParamMapping = { field: string } | { text: string };
export type ParamMap = Record<string, ParamMapping>;

/** The mapping in force for a placeholder: explicit, else the field of the same name. */
export function mappingFor(param: string, map: ParamMap): ParamMapping | null {
  return map[param] ?? (FLOW_FIELDS.some((f) => f.key === param) ? { field: param } : null);
}

/**
 * Why this step's placeholders can't be filled for this trigger, or null.
 * Shared by the builder (inline error) and the save action (refusal).
 */
export function paramMapProblem(params: string[], map: ParamMap, triggerEvent: string | null): string | null {
  const allowed = availableFields(triggerEvent);
  for (const p of params) {
    const m = mappingFor(p, map);
    if (!m) return `Choose what fills {{${p}}}.`;
    if ("text" in m && !m.text.trim()) return `Type the text for {{${p}}}.`;
    if ("field" in m && !allowed.includes(m.field)) {
      const label = FLOW_FIELDS.find((f) => f.key === m.field)?.label ?? m.field;
      return `{{${p}}}: "${label}" isn't available for this trigger — pick another field or type fixed text.`;
    }
  }
  return null;
}

/** Placeholder values for one send, from resolved CRM values plus fixed text. */
export function fillParams(params: string[], map: ParamMap, values: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const p of params) {
    const m = mappingFor(p, map);
    out[p] = !m ? "" : "text" in m ? m.text : values[m.field] ?? "";
  }
  return out;
}
