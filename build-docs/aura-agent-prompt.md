# Auratel ↔ RD Interlocks — Billing Integration Spec

**Audience:** Auratel (Aura) engineers. This is the contract their side builds
against. Everything below is implemented and running on RD's side; only the
Aura half is still outstanding.

**Scope:** per-RD-customer billing where RD admins buy prepaid transcription
credits from Auratel. Aura collects the money through its own Razorpay
account, credits RD via a signed webhook, then debits per transcribed call.
Nothing else in Auratel's product changes.

---

## 1. Model in one paragraph

RD prepays Aura for transcription at **₹39 / audio-hour** (3900 paise; ₹35 was the sandbox value, still used in the examples below). **Aura sets the
rate** (§3.5); RD's admin can only view it. Before transcribing an RD call, Aura asks RD `GET /quota`. After
transcribing it, Aura posts `POST /usage` with the actual seconds, which RD
converts to paise at the current rate and writes a negative-paise ledger
row. Top-ups flow the other way: RD admin picks a rupee amount → bounces
through Aura's hosted page → Auratel runs Razorpay checkout on its own
account → on capture, Aura posts `POST /payments/aura/credit` to RD with a
shared-secret signature → RD writes a positive-paise ledger row. Balance =
`SUM(paise)` over the ledger; never cached.

---

## 2. Config

### What Aura needs from RD

| Aura env var | Value | Notes |
|---|---|---|
| `RD_EXTERNAL_BILLING_BASE_URL` | e.g. `https://rd.sandbox.example.com` | Root URL — endpoints hang off `/api/v1/…`. |
| `RD_EXTERNAL_BILLING_API_KEY` | `<32-byte key>` | The value only. RD stores it labelled as `aura-dev:<key>` or `aura-prod:<key>` in `INTEGRATION_API_KEYS`. |
| `RD_EXTERNAL_BILLING_REDIRECT_URL` | same host as BASE_URL | Where Aura 303s the admin back after payment, to `/credits?paymentId=&amount=` or `?status=cancelled`. |
| `RD_EXTERNAL_BILLING_ORG_ID` | any UUID Aura invents | **Aura-side only.** RD does not read this; RD keys by API-key label. |

### What RD needs from Aura

| RD env var | Value | Who generates |
|---|---|---|
| `AURA_PAYMENT_URL` | `https://<aura-host>/owner/billing/rd-credit` (or whatever path the hosted page lives at — must be publicly reachable, not localhost) | Aura |
| `AURA_PAYMENT_WEBHOOK_SECRET` | 32-byte random, hex or base64 | **Aura generates and shares.** Same value Aura uses to sign `X-Aura-Signature` AND to verify the signed redirect intent (`sig` query param). |

### Secret separation — non-negotiable

- `AURA_PAYMENT_WEBHOOK_SECRET` is a **different value** from the
  `INTEGRATION_API_KEYS` bearer. RD gates the credit webhook on
  `X-Aura-Signature`, NOT on the bearer. A leaked lead-ingest key cannot
  credit the balance.

### Razorpay

- Auratel's own Razorpay merchant account — RD has none.
- Subscribe to the `order.paid` (or `payment.captured`) webhook → Aura's
  internal `/webhooks/razorpay`. Without that subscription no credit is ever
  enqueued to RD.

---

## 3. Endpoints RD exposes

All four are `runtime = "nodejs"`, `dynamic = "force-dynamic"`, JSON in and
out, versioned under `/api/v1/`. Every response carries
`{ ok, apiVersion: "v1", requestId, … }` and an `X-Request-Id` response
header. Pass `X-Request-Id` on the request to correlate logs; otherwise RD
mints one.

### 3.1  `GET /api/v1/transcription/quota`

Pre-flight gate. Call once per transcription; cache the response ≤ 60s per
RD customer. **Treat network failure as `allowed: false`** — never fall
back to Aura's own quota.

**Headers:** `Authorization: Bearer <key>` *(or `X-API-Key: <key>`)*

**200 response:**

```json
{
  "ok": true,
  "apiVersion": "v1",
  "requestId": "…",
  "balancePaise": 7000,
  "balanceSeconds": 7200,
  "ratePaisePerHour": 3500,
  "minimumSeconds": 300,
  "allowed": true,
  "reason": "below_minimum" | "no_rate_configured"   // only when allowed:false
}
```

- `allowed: false, reason: "below_minimum"` — balance is under the 5-minute
  floor. Aura MUST NOT transcribe; still import the lead with
  `extra.transcriptionSkippedReason: "rd_quota_exhausted"`.
- `allowed: false, reason: "no_rate_configured"` — Aura has not set a rate
  yet (§3.5). Same behaviour: do not transcribe.
- `ratePaisePerHour` echoes the rate Aura last set; the floor is RD's.

### 3.2  `POST /api/v1/transcription/usage`

Post-call debit. Call AFTER the transcription finishes (even if it bailed
part-way — send the actual seconds processed). **Idempotent on `callId`** —
a retry with the same `callId` returns the same `ledgerId`, never
double-charges.

**Headers:** auth as above, `Content-Type: application/json`

**Request body:**

```json
{
  "callId": "aura_call_01HP…",
  "seconds": 287
}
```

- `callId` — **must be the same id** Aura sends to `/leads/import` for this
  call. Pick it once per call on Aura's side.
- `seconds` — non-negative integer, max 8 × 3600 (8-hour sanity cap).

**200 response:**

```json
{
  "ok": true,
  "apiVersion": "v1",
  "requestId": "…",
  "ledgerId": "clz…",
  "costPaise": 280,
  "newBalancePaise": 6720,
  "overdrawn": false,
  "idempotent": false
}
```

- `costPaise = ceil(seconds × ratePaisePerHour / 3600)` — Aura does not need
  to compute this; use whatever RD returns.
- `overdrawn: true` when `newBalancePaise < 0`. Still a 200 and the row is
  still written — the hard stop lives in `/quota`. Do not retry an
  overdrawn usage.
- `idempotent: true` means this `callId` already had a row; `ledgerId`
  points to the first one.

**Error codes** (always 4xx/5xx JSON, never a 402):

| HTTP | `error.code` | Meaning |
|---|---|---|
| 400 | `invalid_json` | body wasn't JSON |
| 400 | `invalid_payload` | missing `callId`, bad `seconds`, over the 8h cap |
| 401 | `unauthorized` | missing or wrong bearer |
| 409 | `no_rate_configured` | Aura hasn't set a rate yet (§3.5) — set it, then retry |
| 413 | `payload_too_large` | body > 10 KB |
| 429 | `rate_limited` | see §4 |
| 500 | `internal_error` or `server_not_configured` | RD-side bug or `INTEGRATION_API_KEYS` unset |

### 3.3  `POST /api/v1/payments/aura/credit`

Top-up webhook. Aura calls this once per captured Razorpay payment.
**Idempotent on `paymentId`** — retrying the same payment is a no-op, not
a double credit.

**Headers:**
- `Content-Type: application/json`
- `X-Aura-Signature: <hex HMAC-SHA256 of raw request body using AURA_PAYMENT_WEBHOOK_SECRET>`
- (No bearer — the HMAC is the only credential.)

**Request body:**

```json
{
  "paymentId": "pay_NxxxxxxxxxxxxA",
  "paise": 7000,
  "at": "2026-11-12T10:12:03Z",
  "note": "Checkout success — admin@rdclient.com"
}
```

- `paymentId` — Razorpay's id. `@unique` on RD side.
- `paise` — positive integer, capped at ₹5,00,000 per payment.
- `at`, `note` — optional, informational only.

**200 response:**

```json
{ "ok": true, "apiVersion": "v1", "requestId": "…", "ledgerId": "…", "idempotent": true? }
```

**Error codes:**

| HTTP | `error.code` | Meaning |
|---|---|---|
| 400 | `bad_signature` | `X-Aura-Signature` didn't verify |
| 400 | `invalid_json` / `invalid_payload` | bad body |
| 413 | `payload_too_large` | body > 8 KB |
| 503 | `not_configured` | RD hasn't set `AURA_PAYMENT_WEBHOOK_SECRET` yet |
| 500 | `internal_error` | DB write failed; **retry** |

### 3.4  Signed redirect intent (optional-to-verify, Aura-side)

When the RD admin submits the top-up form, RD 303s to:

```
AURA_PAYMENT_URL?rupees=<int>&exp=<epochMs>&sig=<hex>
```

- `rupees`: plain integer ≥ 1 and ≤ 500_000. No `35.00`, no padding, no `+`.
- `exp`: **epoch milliseconds**. TTL 10 minutes from issuance.
- `sig`: `hex(HMAC-SHA256("${rupees}|${exp}", AURA_PAYMENT_WEBHOOK_SECRET))`.

Rebuild the signed string on Aura's side from parsed numbers before byte-
comparing with `timingSafeEqual`. A padded or decimal form will fail.

The intent is **advisory**, not a gate on RD's side. Aura's own session
decides who may pay. If `AURA_PAYMENT_WEBHOOK_SECRET` is unset on RD, the
redirect still arrives without `exp`/`sig`; fall back to the session gate.

### 3.5  `POST /api/v1/transcription/rate`

**Aura sets the price RD pays.** RD's admin cannot change it; `/credits` shows
it read-only as "Set by Auratel". Until Aura posts a rate, `/quota` answers
`no_rate_configured` and `/usage` answers 409.

**Headers:** `Content-Type: application/json`,
`X-Aura-Signature: <hex HMAC-SHA256 of raw body using AURA_PAYMENT_WEBHOOK_SECRET>`.
Same scheme as §3.3; no bearer needed (a bearer alone must not move money).

**Request body:**

```json
{ "paisePerHour": 3500, "at": "2026-11-12T10:30:00.000Z" }
```

- `paisePerHour` — integer, 1 to 100,000 (₹1,000/hr typo guard; ask RD to raise it if you need more). `3500` = ₹35/hr. Decimals are rejected, not rounded.
- `at` — ISO-8601, when the rate takes effect. Must be **within ±5 minutes of RD's clock** (replay window) and **newer than the latest rate RD holds**. Send the current time.

**200 response:**

```json
{ "ok": true, "apiVersion": "v1", "requestId": "…", "rateId": "…",
  "paisePerHour": 3500, "effectiveAt": "2026-11-12T10:30:00.000Z", "idempotent": false }
```

- Re-posting the price that's already current → 200 `idempotent: true`, same `rateId`, no new row. Safe to retry.
- Changing the rate never rewrites history: past usage stays debited at the rate it was charged at.
- RD's balance is held in paise, so a higher rate means the same balance buys fewer hours.

**Error codes:**

| HTTP | `error.code` | Meaning |
|---|---|---|
| 400 | `bad_signature` | `X-Aura-Signature` didn't verify |
| 400 | `invalid_json` / `invalid_payload` | bad body, non-integer or out-of-range `paisePerHour`, `at` missing or outside ±5 min |
| 409 | `stale_rate` | a newer rate already exists — **don't retry the same body**; re-sign with the current time if you still mean it |
| 413 | `payload_too_large` | body > 2 KB |
| 503 | `not_configured` | RD hasn't set `AURA_PAYMENT_WEBHOOK_SECRET` |

---

## 4. Rate limits, retries, errors

Fixed-window, in-memory on RD. Defaults, all env-tunable:

- Per API key: **240 req/min** (`TRANSCRIPTION_RATE_LIMIT_PER_MINUTE`)
- Per IP: **300 req/min** (`TRANSCRIPTION_RATE_LIMIT_IP_PER_MINUTE`)
- Failed-auth attempts: **10 / 15 min per IP**

On 429:
- `Retry-After` header is set in seconds. Honour it.
- Do NOT degrade a throttled `/quota` to `allowed: false`.
- Do NOT treat a throttled `/usage` as terminal; retry with backoff.

On 5xx (`/usage`, `/payments/aura/credit`): exponential backoff, cap at a
reasonable maximum (e.g. 5 min), **durable** — the credit webhook especially
must retry from a disk-backed outbox, not in-memory, or a crash loses a
captured payment.

On 401: stop and page an operator. It means the bearer is wrong, not that
Aura is rate-limited.

---

## 5. Ordering

For a call with a transcript:

1. `GET /quota` → if `allowed: false`, **skip transcription**, still `POST /leads/import` with `extra.transcriptionSkippedReason`, done.
2. Transcribe.
3. `POST /usage` with the same `callId` Aura will use for the lead.
4. `POST /leads/import`.

**Usage BEFORE lead import.** If the server crashes between, the lead arrives
without usage — harmless. The reverse would be a free transcription.

For a call without a transcript: skip 1–3, just `/leads/import`.

---

## 6. Payment flow (sandbox walkthrough)

1. RD admin opens `/credits`, enters ₹70, submits → RD POSTs `/credits/pay`.
2. RD 303s to `AURA_PAYMENT_URL?rupees=70&exp=<ms>&sig=<hex>`.
3. Aura's hosted page:
   - Authenticates the admin on Aura's side.
   - Verifies the signed intent (see §3.4). If `exp` is past or sig fails, reject.
   - Presents ₹70 as read-only; admin cannot change it.
4. Admin pays via Razorpay Standard Checkout, Aura's keys, Aura's merchant.
5. On the `order.paid` webhook from Razorpay (server-to-server, NOT the
   browser callback), Aura's worker:
   - Enqueues `{ paymentId, paise: 7000 }` to a durable outbox.
   - Outbox worker POSTs `/api/v1/payments/aura/credit` to RD with
     `X-Aura-Signature`. Retries on 5xx/network failure with backoff.
   - Stops on 200 (idempotent or fresh).
6. Browser redirects to `${RD_EXTERNAL_BILLING_REDIRECT_URL}/credits?paymentId=pay_Nxxx&amount=70`.
   - On cancel: `/credits?status=cancelled`.
   - Browser redirect is informational — never gate the credit on it.
7. RD's `/credits` page shows green "Credit applied" if the ledger row
   landed, amber "Crediting…" with 3s auto-refresh if it hasn't yet.

---

## 7. Open items to confirm before sandbox run

Both have been clarified in-chat, pinning here for the agent's record:

1. **`exp` is epoch milliseconds**, not seconds. TTL 10 min.
2. **`rupees` and `exp` are signed as plain integers** — no decimals, no
   padding, no plus. HMAC input is literally `${rupees}|${exp}` with no
   whitespace. Example for ₹35 at `exp=1762988023456`:
   `"35|1762988023456"`.

---

## 8. Things RD still has to do before the sandbox is reachable

(Here for completeness — these are RD-side blockers, not Aura-side work.)

- `npm run db:push` against the live Supabase DB, after per-instance
  confirmation.
- `.env` populated with `INTEGRATION_API_KEYS` (`aura-dev:…`),
  `AURA_PAYMENT_URL`, `AURA_PAYMENT_WEBHOOK_SECRET`.
- Deployment to the VPS (or a tunnel) so Aura can reach the base URL.
- `npm run dev` restart so Prisma loads the three new tables.

---

## 9. Reference — RD-side source of truth

- `src/app/api/v1/transcription/quota/route.ts`
- `src/app/api/v1/transcription/usage/route.ts`
- `src/app/api/v1/payments/aura/credit/route.ts`
- `src/app/api/v1/transcription/rate/route.ts`
- `src/lib/aura-payments.ts` — intent signing + webhook signature verify
- `src/lib/api-auth.ts` — bearer parsing and comparison
- `src/lib/rate-limit.ts` — rate-limit knobs
- `src/lib/transcription-credits.ts` — balance math, rate lookup, audit
- `scripts/e2e/run-transcription.ts` — DB-backed test suite exercising all
  9 sandbox scenarios; mirror these on Aura's side if useful

Any disagreement between this doc and the code above: **the code wins.** Ping
RD to update the doc.
