# WhatsApp templates (WASI)

Status: **submitted to Meta via WASI 2026-12-07, pending approval.** App sender not yet switched to WASI.

## Client decisions (corrections doc, 2026-12-07)
- **Tamil only.** No English templates or auto-replies.
- **Phone 8667038427** in every message; 9342938427 retired.
- **Delivery: 4–5 working days.** Also applied to the quotation PDF terms (`src/lib/quote-pdf-template.ts`); quotation validity stays 7 days.
- **Quotation PDF is staff-triggered.** Generate and send only when staff press "Send", never automatically on enquiry. Auto-quote may still draft.
- **Booking advance of ₹1,000** confirms the order; 100% of the payment is due before delivery.
- Welcome message keeps its 3 highlights and may get 2–3 more bullets later (that means editing the template and getting it re-approved).

## Templates (all `ta`)
WASI requires named params (lowercase snake_case), no param at the start or end of the body, and at least 7×params+2 words. All of these pass WASI's own validator.

| Name | Category | Params | Notes |
|---|---|---|---|
| welcome_message_v2 | Marketing | none | Copy of the approved `welcome_message` with the phone fixed. The API can't edit approved templates; delete the old one in WASI once v2 is approved. |
| enquiry_received | Utility | customer_name | |
| quotation_shared | Utility | customer_name, quotation_number, brick_count | DOCUMENT header (quotation PDF). Shows the brick count, not the price, so customers open the PDF. |
| quotation_followup | Utility | customer_name, quotation_number, valid_until | Asks for the ₹1,000 advance (Gpay/PhonePe 7010414655) and lists the site terms: tube-level basement, lorry access or shifting charge, unloading space, 1st/2nd floor charge, 100% before delivery. |
| order_confirmed | Utility | customer_name, order_number, brick_details | Acknowledges the ₹1,000 advance; 100% due before delivery; delivery in 4–5 working days after full payment. |
| payment_reminder | Utility | customer_name, order_number, balance_amount | |
| payment_received | Utility | customer_name, order_number, amount_received | |
| delivery_scheduled | Utility | customer_name, order_number, delivery_date | 3-item checklist, plus a separate shifting charge if the lorry can't reach the site. |
| site_preparation_guide | Utility | customer_name, cement_bags | |
| delivery_completed | Utility | customer_name, order_number | |
| work_completed_feedback | Marketing | customer_name | |

The exact bodies live in WASI (`GET /api/v1/templates`).

## To do before going live
- Switch `src/lib/whatsapp-send.ts` from direct Meta to WASI `POST /api/v1/messages` (named `params`, `headerMediaUrl` for the PDF). Store the WASI key only in `/opt/rdi/app.env`.
- Fill params per template from lead, quotation and order data.
- Add a staff "Send on WhatsApp" action on the quotation, backed by a public, unguessable, expiring PDF link for `headerMediaUrl`.
- Test on a staff number first: Tamil text, staff PDF trigger, payment messages. Then enable the WhatsApp tick (only after Vercel/Supabase are retired, so nothing is sent twice).

## Quotation video sequence (decided 2026-12-07)
- 3 videos in total, sent 15 h, 48 h and 96 h after the quotation is sent. Nothing is sent alongside the quotation itself.
- Built on the existing WaSequence. Step delays count from the previous step, so they are 900, 1980 and 2880 minutes.
- Start the sequence when staff send the quotation on WhatsApp, not when a lead is moved to "Quoted" by hand.
- Each video is a Tamil template with a VIDEO header (MP4, ≤16 MB, likely Marketing). The video URL is passed at send time.
- Blocked on: the 3 video files and what each one shows.
