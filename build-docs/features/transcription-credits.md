# Transcription Credits (Aura integration)

## Purpose

The outside Transcriber ("Aura" / Auratel) will stop consuming its own quota
and start drawing from RD Interlocks' prepaid balance. One rupee value lives
in one place — a ledger on RD's side. Aura asks RD before every transcription
and reports actual usage after. RD is the only source of truth; Aura is a
thin consumer.

## Pricing

- Rate: **₹39 per hour of call audio** (3900 paise; owner decision 2026-11-13,
  was ₹35 in the sandbox). Auratel pushes it; RD stores it as a row and debits
  RD's balance at it. It is RD's price, independent of Aura's own STT cost.
  Examples below still use the ₹35 sandbox/test fixture.
- Billed per **second**, not per hour: `cost_paise = ceil(seconds * paisePerHour / 3600)`.
  Hour-granularity would charge a full hour for a 30-second call; this is the honest
  meter. Store seconds (integer) to avoid float drift; derive hours only for display.
- Rate changes are forward-only (new ledger rows use the new rate; past usage
  is immutable).

## Data model (prisma)

Three tables.

```
TranscriptionRate
  paisePerHour Int             // 3500 for ₹35.00/hour
  effectiveAt  DateTime
  // latest row where effectiveAt <= now() is the active rate.

CreditLedger
  kind        String           // topup | usage | adjustment | refund
  paise       Int              // signed: +topup, -usage
  seconds     Int?             // only on usage
  callId      String? @unique  // usage dedup key
  externalRef String? @unique  // Razorpay pay_… — stops /verify + webhook
                               //   double-crediting the same payment
  rateId      String?          // rate row applied (for usage)
  note        String?
  createdById String?
  createdAt   DateTime

TranscriptionAudit
  kind        String           // quota | usage
  outcome     String           // ok | rejected | unauthorized | throttled
                               //    | error | idempotent
  statusCode  Int
  apiKeyLabel String
  requestId   String
  callId      String?
  message     String
  payload     Json?             // only on rejections/errors
  receivedAt  DateTime
```

Balance is `SUM(paise)` across the ledger — no cached column. Reads are cheap
(indexed, small table). A cached counter would drift the moment someone
writes a manual adjustment.

The audit table mirrors `LeadImport`: it captures the rejects (bad JSON, auth
failures, rate-limited) that produce no ledger row, so "what did Aura send"
is answerable from one table. Successful usage writes are logged here too;
the ledger row carries the money, the audit row carries the request context.

## Endpoints (RD exposes to Aura)

Both authenticated with the existing `INTEGRATION_API_KEYS` scheme
(see [.env.example](.env.example) line 26), under a new `transcriber-aura:` label.
Routes mirror the existing `/api/v1/leads/import` style.

### `GET /api/v1/transcription/quota`

Pre-flight check Aura runs **before** transcribing. Returns:

```json
{
  "balancePaise": 125000,
  "balanceSeconds": 12857,
  "ratePaisePerHour": 3500,
  "minimumSeconds": 300,
  "allowed": true
}
```

`allowed` is `false` when balance is below the floor (default: 300s / 5 minutes).
Aura **must not** transcribe when `allowed` is false; it sends the call to RD
as an untranscribed lead instead (same import endpoint, no transcript fields).

### `POST /api/v1/transcription/usage`

Posted by Aura **after** a transcription completes, before (or alongside) the
lead import. Body:

```json
{
  "callId": "c-abc123",
  "seconds": 287,
  "startedAt": "2026-11-11T10:04:33Z",
  "finishedAt": "2026-11-11T10:09:20Z"
}
```

Behaviour:

- Looks up the active `TranscriptionRate` row.
- Computes `paise = ceil(seconds * paisePerHour / 3600)`.
- Inserts a `CreditLedger` row with `kind=USAGE`, `paise=-cost`, `callId=…`.
- `callId` is `@unique` — a retried POST with the same `callId` returns the
  already-recorded row (200), **does not** write a second debit.
- Returns `{ ledgerId, costPaise, newBalancePaise }`.
- If the write would take balance below zero: still writes the row (the
  transcription already happened), but flags `overdrawn: true` in the response
  so Aura can log it. Hard-stop lives in `/quota`, not here.

## RD-side UI

One admin page, `/credits`, added to the Automation group in Settings.

- Balance tile with remaining hours at the active rate.
- **Top-up — online via Auratel** when `AURA_PAYMENT_URL` is set: the form
  POSTs to `/credits/pay`, which signs a 10-min intent (`rupees|exp`, HMAC)
  and 303s to Auratel's hosted payment page with `?rupees=&exp=&sig=`.
  Auratel runs Razorpay on **its own merchant account**, captures the
  payment, then posts a signed credit to RD's
  `POST /api/v1/payments/aura/credit`. RD verifies the HMAC (shared secret
  `AURA_PAYMENT_WEBHOOK_SECRET`) and writes a `topup` with
  `externalRef = <razorpayPaymentId>`. The unique index makes retries
  idempotent. Browser return from Auratel to `/credits` is informational
  only — the webhook is the authoritative credit path, so closing the tab
  mid-redirect never loses a credit.
- **Popup (2026-11-12, owner request):** the top-up form opens Auratel in a
  popup (`target="auratel-payment"`) so RD's tab and login stay put. Auratel
  `postMessage`s `{source:"auratel-payment", status, paymentId, amount}` to
  RD's origin and closes; RD accepts it only from `AURA_PAYMENT_URL`'s exact
  origin ([aura-popup-message.ts](../../src/lib/aura-popup-message.ts)) and
  navigates to the existing `/credits?paymentId=` / `?status=cancelled` view.
  Popup blocked → same-tab POST (old flow). Message lost (origin mismatch) →
  RD refreshes when the popup closes. No COOP header on `/credits` (would cut
  `window.opener`).
- **Top-up — manual** when the Aura settings are absent, or as a fallback
  form under a `details` disclosure.
- Rate is **read-only** on `/credits` ("Set by Auratel"). Auratel sets it via
  `POST /api/v1/transcription/rate` (HMAC-signed, `{ paisePerHour, at }`).
  Each change is a new `TranscriptionRate` row with `effectiveAt = at` — never
  a mutation — so the rate past usage was debited at stays auditable.
  Guards: integer 1–100,000 paise/hr; `at` within ±5 min of RD's clock
  (replay window); `at` must be newer than the latest rate (409 `stale_rate`,
  no rollback); re-posting the current price is idempotent.
- Adjustments: owner, admin or manager (same `requireAdmin` gate as the page), note required.
- Ledger table shows last 50 rows with kind, signed amount, seconds and note.

Access: `requireAdmin()` — owner, admin or manager (the house `isAdmin`
set, same gate as `/settings`). Other roles are redirected.

### Why Aura-hosted, not RD-hosted Razorpay

Earlier drafts had RD create Razorpay orders directly. That was wrong: RD
has no Razorpay merchant account, and shouldn't hold one — it doesn't
collect money from any other party. Running payments through Auratel's
Razorpay is the real contract: RD pays Auratel for transcription, Auratel
collects, RD gets credit on their ledger. The RBI payment-aggregator
question was closed by the owner on 2026-11-13: RD is Sirah's own client,
so this is direct prepaid service billing. Each top-up must get an invoice
from Sirah OS; no live top-ups until that path exists (MEMORY.md).

## Impact map

| Thing it touches | What could break |
|---|---|
| `prisma/schema.prisma` | New tables; see [MEMORY.md](../MEMORY.md) — schema push on the live DB. No destructive change. |
| `.env.example` | New label in `INTEGRATION_API_KEYS`; existing keys unchanged. |
| `src/app/api/v1/leads/import/route.ts` | **No change.** Lead import is orthogonal; usage is its own endpoint. |
| `src/app/(app)/` nav | One new entry (`/credits`), admin-only. |
| Aura side | Must add quota pre-check + usage post, refuse to transcribe on `allowed=false`, send untranscribed leads in that case. Spec in [../aura-agent-prompt.md](../aura-agent-prompt.md). |

## Edge cases

- **Clock skew between Aura and RD.** `seconds` is Aura's measurement; RD trusts it.
  If this ever matters, RD can sample `finishedAt - startedAt` and warn on drift.
- **Partial transcription failure.** Aura reports `seconds` for what it actually
  processed. If Aura fails mid-call it reports whatever it got, not the full length.
- **Negative balance.** Possible if Aura checks quota, transcribes a long call,
  and posts usage that overshoots. Allowed, logged, surfaced on the credits
  page in red. The `/quota` floor (5 min) absorbs almost all of it.
- **Rate change mid-call.** The rate row active at `createdAt` applies. A call
  that straddles the change is debited at the new rate; acceptable because
  Auratel changes it rarely. A raise also means the existing paise balance buys
  fewer hours — the balance is money, not hours.
- **Idempotency.** `callId` `@unique` on USAGE rows. A replayed POST is a no-op.
- **Aura offline.** No usage recorded; RD's balance is untouched. Aura catches
  up when it comes back. (No reconciliation job in v1.)

## Acceptance criteria

1. Admin can top up ₹1000 and see balance = ₹1000.00 on `/credits`.
2. `GET /quota` returns `allowed=true` with balance of 300s + 1s, `allowed=false`
   with 299s.
3. `POST /usage` with `seconds=287` deducts `ceil(287 * 3500 / 3600) = 280 paise`
   (₹2.80). Balance drops by exactly that.
4. Replaying the same `POST /usage` body does not deduct again; same `ledgerId`
   returned.
5. Auratel changing the rate from ₹35 to ₹40 (signed POST) inserts a second
   `TranscriptionRate` row; past USAGE rows still show the old rate in audit.
   An unsigned, stale or out-of-window request changes nothing. RD's admin
   has no way to change it.
6. Non-admin cannot see `/credits`.

## Build order

1. Schema + migration (3 tables).
2. `/api/v1/transcription/quota` and `/usage`.
3. `/credits` page (balance + top-up + ledger).
4. Aura-signed rate endpoint (replaced the admin rate editor, 2026-11-12).
5. Tests for the four endpoints and the paise math.
6. Hand [../aura-agent-prompt.md](../aura-agent-prompt.md) to the Aura team.

## Transcription on/off switch (2026-12-23)
- **Purpose:** RD's admin can stop Auratel transcribing (and billing) calls without asking Auratel.
- **Architecture:** `Settings.transcriptionEnabled` (Boolean, default true; additive column). `/credits` shows On/Off and a Turn off/on button (`setTranscriptionEnabled`, requireAdmin). `/quota` returns `allowed:false, reason:"transcription_off"` while off; Auratel's worker already skips transcription on a deny and still imports the lead. No Auratel change.
- **Impact map:** `prisma/schema.prisma` (Settings), `lib/transcription-credits.ts`, `api/v1/transcription/quota`, `/credits` page + actions, Settings card text. `/usage` unchanged: a call Aura already transcribed is still billed.
- **Edge cases:** no Settings row → on. Auratel caches `/quota` for 60s, so the switch takes up to a minute. The button sets the state opposite to what the page showed (fixed at render), so a stale page re-applies a state instead of flipping it back.
- **Acceptance:** TX-10 off denies with a 2h balance; TX-11 back on allows; card visible only to admins.
