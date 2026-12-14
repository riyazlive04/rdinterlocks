# WhatsApp automation flows (built by staff in the CRM)

Status: **Built 2026-12-12** (approved with chatbot replies added as phase 2). Uncommitted.

## Purpose
Staff build their own WhatsApp flows ("when X happens, wait, send this message, wait, send that one…") without a developer. Today's sequences already have a trigger and timed steps, but three gaps stop staff from building real flows:
1. **Details only partly filled:** only `{{customer_name}}` is filled in. Templates such as `quotation_followup`, `order_confirmed` and `payment_reminder` need the quotation number, amounts and dates, so those templates can't be used in a flow today.
2. **Too few triggers:** there's no trigger for "advance paid", "order confirmed" or "delivery done".
3. **After-sale messages are blocked:** every send stops once a lead is won or lost, which blocks all after-sale messages.

## What staff get (WhatsApp → Automation flows, the renamed Sequences)
- **Trigger** (one per flow):
  - Manual
  - Lead enters a stage (a new enquiry is "enters New")
  - Quotation sent on WhatsApp
  - Quotation accepted (order created)
  - Payment approved
  - Delivery marked done
- **Steps:** "Wait N hours/days → send template". A step with a video template also picks a video.
- **Details:** each template placeholder is filled from a CRM field, or from fixed text the staff type. Placeholders whose name matches a field fill themselves automatically, so most templates need no setup.
- **Preview:** the filled-in message, using sample values.
- **Per-flow switch:** "Stop when the lead is won or lost". On for sales flows, off for after-sale flows.
- **Unchanged:** opt-out, quiet hours, the daily cap per lead, approved templates only, the message log.

## Fields available (resolved at send time from the event that started the flow)
| Field | Source | Needs |
|---|---|---|
| customer_name | lead | any trigger |
| quotation_number, brick_count, valid_until | the quotation | quotation, order or payment trigger |
| order_number | the quotation number (orders have no number of their own) | order or payment trigger |
| brick_details | quotation items ("8\" – 4,000 nos") | quotation trigger or later |
| amount_received, balance_amount | the approved payment / quotation balance | payment trigger |
| delivery_date | the delivery | delivery trigger |
| any other (e.g. cement_bags) | fixed text typed in the step | — |

If a field isn't available for the flow's trigger (e.g. `delivery_date` on a quotation flow), the step can't be saved. At send time a blank value refuses the send, as it does today.

## Architecture
- **Schema (all additive):**
  - `WaSequence.triggerEvent` (`quote_sent | quote_accepted | payment_approved | delivery_done`, null = stage/manual); it replaces the `triggerOnQuoteSent` boolean, migrated in the same change.
  - `WaSequence.stopOnWonLost` (Boolean, default true).
  - `WaSequenceStep.paramMap` (Json).
  - `WaEnrollment.context` (Json: quotationId / paymentId / deliveryId).
  - `WaTemplate.body` (synced from WASI, for the preview).
- **Hooks:** `sendQuotationOnWhatsapp`, `markQuotationSent` (WhatsApp channel only, added 2026-12-14), `acceptQuotation`, `approvePaymentAction` and `setDeliveryDone` each call a single `triggerWaEvent(event, leadId, context)`, after their own write succeeds. A failure to enroll is logged and never undoes the business action.
- **Finding the lead:** deliveries and payments find their lead via order → quotation → lead. A direct-sale order with no quotation has no lead, so no WhatsApp.
- **Tick:** resolves params from paramMap + context, and passes `ignoreWonLost` when the flow has it off.
- **UI:** the existing step builder becomes the flow page (trigger card, step cards with wait in hours/days, template, video, field mapping, preview). No drag-and-drop canvas: a vertical list matches linear flows and stays usable on a phone.

## Phase 2: chatbot replies (WhatsApp → Chatbot replies)
- **Rules (`WaAutoReply`):** name, match type (`contains` / `exact` / `any`), keywords (English or Tamil), reply text (≤1,000 chars), order, on/off.
  - Keyword rules are checked by order, and the first match answers. The single active "any message" rule is the fallback (a second active one is refused on save).
- **Incoming route:** `POST /api/v1/whatsapp/wasi-webhook`.
  - Verifies `x-wasi-signature-256` with `WASI_WEBHOOK_SECRET`, reusing Meta's verifier (same scheme). Fails closed with a 401 when unset or wrong.
  - Parser (`extractInboundMessages`): WASI's real envelope, read from WASI's source (`forwardRunner.js`): `{event, data: {message_id, contact: {wa_id, name}, message: {body, sent_at}}}`, signed hex HMAC-SHA256 of the body with the per-WABA `forward_secret`. Meta's shape is also accepted. An unrecognised delivery logs its key names only.
- **Shared handler (`lib/whatsapp-receive.ts`), used by both webhooks:**
  - Records the message, de-duplicating redeliveries by message id.
  - STOP opts the lead out.
  - Any reply stops the lead's running flows (stopReason `replied`).
  - Then auto-replies. This happens on the WASI route only, because the old Meta route is unchanged.
- **Reply send (`sendWaAutoReply`):** WASI `type:"text"`. It always answers a message the customer just sent, so it's inside the 24 h window.
  - Quiet hours and the daily cap don't apply, and auto-replies don't count toward the cap.
  - Opt-out still applies.
  - The same rule won't answer the same lead twice within 12 h (`WaMessage.autoReplyId`).
- **Unknown numbers:** logged, no lead created, no reply. This is open: creating leads from any sender is the client's call.
- **Setup in WASI:** admin panel → Clients → RD client → CRM Inbound Forwarding: URL `https://crm.rdbricks.in/api/v1/whatsapp/wasi-webhook`, event `message.received`. WASI generates the secret (`wabas.forward_secret`, returned by the save call, not shown in the admin UI); it goes in the server's `WASI_WEBHOOK_SECRET`.

## Decisions made while building
- Flow actions return `{error}` instead of throwing, because production builds hide thrown server-action messages.
- After-sale triggers (accepted / payment / delivery) force "stop when won/lost" off, because the lead is already won.
- A won/lost stage change and `syncLeadWonForQuotation` now stop only flows that have `stopOnWonLost` on.
- `setDeliveryDone` fires only on the not-done → done change, so a repeat click doesn't restart flows.
- Changing a flow's trigger re-checks its steps' field choices.
- Field values are read at send time, so a revised quotation is described as it is now.

## Out of scope (named, not built)
- **Branching** (if/else).
- **A "delivery scheduled" trigger:** deliveries are recorded after the fact in 4 screens, so there's no scheduled event to hook.
- **Creating leads from unknown WhatsApp numbers.**

## Impact map
- `prisma/schema.prisma`: 6 additive columns, the `WaAutoReply` table, and a backfill of `triggerEvent` from `triggerOnQuoteSent`.
- `lib/whatsapp-send.ts`: an `ignoreWonLost` option.
- `lib/lead-stage.ts`: the trigger helper is generalised.
- `api/v1/whatsapp/tick`: params from paramMap + context.
- `whatsapp/actions.ts`: step validation (fields per trigger) and the template sync stores the body.
- `quotations/actions.ts`, `clients/actions.ts`: hooks added after the existing writes.
- Sequence pages: the builder UI.
- Risk: a hook throwing inside an existing action. Mitigation: hooks run after the write, inside try/catch.

## Edge cases
- The same event happens twice (e.g. two payments): the flow restarts with the newest context, because enrollment is one per lead and flow.
- A template edited in WASI so it gains a placeholder: the step shows "unmapped", and sends are refused until it's fixed.
- A flow is deactivated mid-run: existing rule, active runs stop.
- Steps are edited while leads are in the flow: existing rule, locked.
- An opted-out lead is never enrolled.

## Acceptance criteria
- Staff create a flow with a payment trigger → `order_confirmed` with no mapping needed; approving a payment enrolls the lead, and the tick sends the template with quotation number and amounts filled in.
- An after-sale flow (stop when won/lost OFF) sends to a won lead; a sales flow (ON) doesn't.
- A field unavailable for the trigger can't be saved; fixed text works.
- The preview shows the filled message.
- E2E covers each trigger hook, param resolution per field, the won/lost switch and save validation (WASI stubbed). All existing suites stay green.
