# Test strategy and results

## Strategy

Four layers, in cost order:

1. **`npm run typecheck`** (`tsc --noEmit`) — the only gate that existed
   before this branch.
2. **`npm run lint`** — ESLint was never actually installed; `npx eslint` was
   fetching a throwaway copy each time, which is why it always failed. Now
   installed with a flat config (ESLint 9 no longer reads `.eslintrc`).
3. **`npm run test:unit`** — suites needing no database at all. They run
   anywhere, including CI with no services.
4. **`npm run test:db`** — suites against a real Postgres, using the `tc` /
   `eq` / `ok` / `throws` / `run` harness.

`npm test` runs all four. `npm run test:pdf` is kept separate because it needs
a headless Chrome: a missing browser is an environment problem, not a code
regression.

### Running the database suites

Every suite in `scripts/e2e` **refuses to run unless `DATABASE_URL` is
local**, because they write and delete rows.

```
docker run -d --name rdi-test-pg \
  -e POSTGRES_USER=rditest -e POSTGRES_PASSWORD=rditest -e POSTGRES_DB=rditest \
  -p 55432:5432 postgres:16-alpine

export DATABASE_URL=postgres://rditest:rditest@127.0.0.1:55432/rditest
export DIRECT_URL=$DATABASE_URL     # BOTH — see the warning below

npm run test:seed    # schema + seed + zones + prices + quote settings + stages
npm test
```

`E2E_ALLOW_REMOTE_DB=yes` overrides the per-suite guard. Do not point it at
the hosted Supabase database — that is production and takes live writes.

> **`DIRECT_URL` must be set too, and `npm run test:seed` now enforces it.**
> The suite guards all check `DATABASE_URL`, but `prisma db push` and
> `prisma migrate` connect through **`directUrl`** — and `.env` supplies
> `DIRECT_URL` pointing at the live Supabase database. So overriding
> `DATABASE_URL` alone and running a push passed every existing guard and
> would have written the schema change to production, then run
> `prisma/seed.ts`, which truncates 34 tables. `scripts/guard-local-db.mjs`
> now refuses unless **both** urls are local; `ALLOW_REMOTE_DB_PUSH=yes`
> overrides it. Found while wiring CI, not by it.

## Results

All figures below are from a real run against a throwaway Postgres on
2026-11-03, and again from an empty database to confirm the CI path.

| Suite | Covers | Result |
|---|---|---|
| `run-nav.ts` | Navigation grouping (phase 6) | **50/50** |
| `run-offline.ts` | Lead normalisation, webhook signing, pure logic | **128/128** |
| `run-order-status.ts` | One order-status vocabulary after the `main` merge | **35/35** |
| `run-pricing.ts` | The rate chart, transcribed twice and compared | **226/226** |
| `run-rbac.ts` | RBAC, duty, payment gate, security fixes | **52/52** |
| `run-actions.ts` | Stage transitions, task delegation, priority & progress, password rule | **229/229** |
| `run-task-extensions.ts` | Categories, checklists, notes, files, recurrence | **164/164** |
| `run-collections.ts` | Outstanding balance and ageing (phase 7) | **73/73** |
| `run-allocation.ts` | Godown stock allocation (phase 8) | **51/51** |
| `run-die.ts` | Die register: lifecycle, money unwind, three gates | **46/46** |
| `run-permissions.ts` | Area grouping, grant writes, who may administer whom | **79/79** |
| `run-db.ts` | Quotation pricing/numbering, the real order-to-cash spine, WhatsApp gates, Meta ingestion | **121/121** |
| `run-pdf.ts` | PDF render, pagination, XSS escaping, Tamil shaping | **18/18** |
| `probe-routes.mjs` | All 60 routes, authenticated as owner (now incl. `/avm`, `/clients/register`) | all 200 |
| `npm run build` | Production build | clean |

**1,254 assertions, 0 failures** (`npm test` exit 0). Typecheck clean.
Lint: 0 errors, 17 warnings, all pre-existing unused imports.

### Team merge: `Employee` into `User` (2026-11-11)

| Check | Result |
|---|---|
| `npx tsc --noEmit` | clean |
| `npx eslint .` | 0 errors, 17 warnings (all pre-existing unused imports) |
| `npm run test:unit` | **50/50**, **128/128**, **35/35** — no regressions |
| `npm run build` | clean; `/settings/employees` gone from the route list, `/settings/users` present |
| `probe-routes.mjs` | **all 62 routes 200**, incl. `/employees`, `/employees/[id]`, `/payroll`, `/leave`, `/loading`, `/reports?kind=wages` |
| `migrate diff` after applying | **empty migration** — live schema now matches the code exactly |
| snapshot diff | exactly the intended change, nothing else (see below) |
| `scripts/e2e/run-team-merge.ts` | **NOT RUN** — see gap below |

**`/payroll` and `/leave` were never in `probe-routes.mjs`** and are the two
screens this change touched most. Added; both 200.

**Snapshot diff** (`prisma/pending/2026-11-11-{before,after}-employee-merge.txt`),
68→67 tables, 621→618 columns:
- `Employee` table and its 9 columns dropped; `User` 2 → 8 rows
- 6 × `employeeId` → `userId`, identical type and nullability each time
- `User` gained the 6 payroll columns
- nothing else

**Live data after the merge** — the six staff carried across with their job
titles and salaries intact, all at `role=staff` (the owner's choice), each with
a 60-char bcrypt hash of random bytes they cannot sign in with:

| Name | role | jobTitle | pay |
|---|---|---|---|
| Admin | admin | — | not tracked |
| Manager | manager | — | not tracked |
| Dhinakar | staff | Manager | ₹17,000 monthly |
| Mubarak | staff | Supervisor | ₹15,000 monthly |
| Dharshini | staff | Accounts | ₹10,000 monthly |
| Vidhya / Elaiyarani / Thavamani | staff | Telecaller | ₹10,000 monthly |

#### Regression found and fixed during review

The reports' **role column read `Employee.role`, which WAS the job title.**
After the merge `User.role` is the access level, so the wages sheet and the
salary report listed six people as "staff" — losing the only distinction that
column carried. Both sites now read `jobTitle ?? role`
(`src/lib/reports.ts:1079`, `:1434`). Verified live: `/reports?kind=wages`
renders "Telecaller", "Supervisor" and "Manager" against the right names.

Checked and found safe for the same class of bug: `/payroll` (uses
`personType`, unchanged), `/leave` and `/loading` (names only). The accrued
salary loops are guarded by `earned > 0` and `payRate <= 0`, so the two office
logins with no salary add no ₹0 rows.

**Rendered-output checks** (authenticated as owner against the dev server):
`/employees` shows the imported names, job titles, `₹17,000` and `no salary set`;
`/settings` shows **Team** and no longer links to `/settings/employees`, which
now returns **404**. The "Pay & details" form fields (`Job title`, `Pay rate`,
`Salary frequency`, the `driver, watchman…` placeholder) are confirmed present
in the shipped client bundle — they are inside the conditional edit form, so
they are absent from the initial HTML by design.

#### Gap: the new suite has not been run

`scripts/e2e/run-team-merge.ts` (TM-01…TM-06) is written and typechecks, but
**no assertion in it has ever executed.** It writes and deletes rows, so it
refuses a non-local `DATABASE_URL` — and this machine has no reachable
throwaway database: Docker Desktop would not bring its daemon up, and the
native PostgreSQL 18 on `localhost:5432` needs a password nobody has supplied.
Running it against production was not attempted and must not be.

TM-06 is the one whose absence matters: it is the only check on the
`deleteUser` payroll guard, and that guard is all that stands between a delete
and silently detaching an unsettled advance from the person who owes it.

### After merging `main` (2026-11-03)

The merge of `origin/main` conflicted in 23 files. Re-verified afterwards:

- `npm test` — **1,254/1,254**, exit 0.
- `prisma db push` against the throwaway database — the merged schema
  applies cleanly; `prisma validate` passes.
- `probe-routes.mjs` — all 60 routes return 200 as the owner, including
  the two routes `main` added.

**The merge's one real bug was invisible to the suites.** Both branches
defined `Order.status` differently and every assertion still passed,
because each suite seeds its own vocabulary and never meets the other's.
The owner's "Pending orders" panel rendered empty with no error. Found by
diffing the merged schema against each side and reading what the literals
actually matched — not by a test. `run-order-status.ts` exists so the next
one fails loudly; see `features/order-status.md`.

Two test expectations were updated rather than the code, both because a
route legitimately joined a group the test enumerated:
`NAV-04` now expects `register` under Sell and `avm` under Move, which is
what the rule recorded in that very test requires — a supervisor holds
`sales` and `tipper`, so hiding those links would leave pages they can
open with no way to reach them.

### Notable cases

| Case | Why it matters |
|---|---|
| `NAV-01` | Grouped output is set-equal to `visibleNav` for all six roles. If grouping ever drops an item a role silently loses a route, and on mobile `/menu` is the only way to it. |
| `COLL-02` | The three ageing buckets always sum to the balance, across five shapes of input including a return that exceeds its order. This is what makes the collections view checkable. |
| `COLL-03` | Σ reported paid = Σ `ClientPayment` = the cashbook entries behind them. If these disagree the queue is reporting money the cashbook does not have. |
| `ALLOC-10` | Carries a **verbatim copy of the original `fulfilment/page.tsx` logic** and compared 591 order allocations across 200 generated scenarios: zero disagreement. A refactor checked against the behaviour it claimed to preserve, not against itself. |
| `ALLOC-05` | A dispatched order neither claims stock nor reports a shortfall — the special case most likely to be lost in the extraction. |
| `STAGE-02` | The full 4×4 transition matrix for supervisor and owner. A supervisor has exactly 7 legal moves; an owner has all 16. |
| `TASK-05` | The assignee may complete a task but **not** delete it. Same actor, same task, opposite answers — asserted side by side. |
| `TC-DBQ-06` | Now drives the real spine: sent → payment recorded → manager approves → order. |
| `PW-01` | The password minimum follows `isFullAccess` for every role, and the owner/manager refusal explains itself rather than reading as arbitrary. |
| `DIE-07` | Deleting a costed die strands no `CashEntry` — the production incident recorded in MEMORY, now a permanent assertion. |
| `PERM-01` | Every access area is in exactly one group, and no group names an area that does not exist. An ungrouped area would silently not render and look exactly like a revoked grant. |
| `PERM-12` | A revoked grant binds on the next read, which is only true because the security review made sessions revocable. Pinned on the screen that makes the promise. |
| `RATE-01` | The rate chart is written out **twice** — once as the app's data, once in the suite, read off the PDF independently — and the two are compared cell by cell. One copy proves nothing; a mistyped digit does not fail anything on its own, it just quotes the wrong price. |
| `RATE-03` | Dindigul is in the 160-300 km band, pinned by name because that is the error the new sheet caught: it had been transcribed into 110-160, a ₹3/brick under-quote. |
| `RATE-08` | Every one of the 9 bands is priced **through `resolveQuotationItems`**, not just checked as data — the path a telecaller actually takes. |
| `TASK-11` | A legacy `wip` row counts as active. Written as "not done" rather than "is open", which is exactly the mistake that hid those rows from all three dashboards. |
| `TASK-15` | Runs the **old** `status: "open"` filter alongside the new one and asserts the old one saw fewer tasks — the bug is demonstrated, not just fixed. |
| `TASK-08` | A deliberate duplicate of TASK-01's core, as a regression pin that priority and progress did not widen who may assign to whom. |
| `ATT-02` | Filenames cannot escape a `Content-Disposition` header — path traversal both ways, CRLF injection, quotes and semicolons. The name reaches a header, so it is sanitised on the way in **and** again on the way out. |
| `REC-04` | Reopening and re-completing a repeating task makes no second successor. Without the conditional claim the reopen button is a task duplicator. |
| `REC-06` | An uncompleted daily routine still has exactly one row after six months — the argument for completion-driven recurrence, asserted rather than asserted-about. |

### Fixed on this branch

- **`run-rbac.ts` had never actually been executed.** It was type-checked
  only. Now run end to end against a throwaway Postgres: 50/50.
- **`run-db.ts` exercised the pre-payment-gate story.** `TC-DBQ-06` called
  `convertQuotationToOrder` directly — a route no user can take since the
  payment gate landed, so a regression in the gate itself would not have
  shown up. Rewritten to drive record → approve → order, keeping every
  original assertion (frozen price copied, client origin recorded, lead moved
  to won with history, double-approval refused) and adding the ones the gate
  is for: a claim banks no money and creates no order, approval writes exactly
  one cashbook entry, a second approval double-counts nothing.
- **Stage transitions and task delegation were untested.** Next.js server
  actions cannot be driven over HTTP from a script — the client posts an
  encrypted action id minted at build time, and `requireSession()` needs a
  request context. Rather than leave the rules untested or fake a request, the
  **decisions** were lifted into pure functions (`decideStageChange` in
  `fulfilment/stage.ts`; `canCreateTaskFor` / `canUpdateTaskStatus` /
  `canReassignTask` / `canDeleteTask` in `lib/roles.ts`) and the actions now
  call them. The security boundary did not move: every role passed in is still
  read from the database inside the action, never taken from the request.
- **No CI.** `.github/workflows/ci.yml` runs typecheck, lint, both suite
  groups and the build on every push and PR, against a disposable Postgres
  service container. CI holds no secrets — the suites would refuse a remote
  database anyway.

### Verified live, before being made permanent

Run against the live database with temporary scripts, which were then deleted
and rewritten as the suites above.

| What | Result |
|---|---|
| Full order-to-cash spine, 24 assertions | 24/24 |
| Login creation and sign-in for each role, 17 assertions | 17/17 |
| Security fixes after the review, 9 assertions | 9/9 |
| All 79 routes, authenticated as Admin | all 200 |
| 19 routes × 4 roles | 0 server errors; access matrix correct |
| Webhook: signed, idempotent, forged, stale, no-phone | 201 / 200 same ref / 401 / 408 / 400 |
| Cron endpoints with no key and a bad key | 401 on all four |
| PDF render → freeze → serve frozen | 453 KB, valid header, SHA matched |

**One mistake worth recording.** A temporary cleanup script matched
`CashEntry.note` when the field is `notes`, inside a `.catch()`, so it failed
silently and left an orphan ₹98,000 entry in the production cashbook. Found,
confirmed unlinked, deleted. Every permanent suite now deletes the `CashEntry`
explicitly by id and says why.

## Remaining gaps

- **No test drives a server action through HTTP.** The decisions are covered
  (above); the thin authenticate-and-write shells around them are not. Closing
  this properly needs a browser driver, which would be the first such
  dependency in the repo.
- **`ALLOC-09`** (owner/manager overriding a refused dispatch) is covered as a
  decision, not through `createDelivery` itself, for the same reason.
- **No test asserts rendered output.** `probe-routes.mjs` proves 61 routes
  return 200 and the nav suite proves what the sidebar is given, but nothing
  checks what a page actually looks like.
- **The PDF suite is `continue-on-error` in CI**, so a genuine PDF regression
  there would be visible but not fail the run.
- **Concurrency is tested only where it is claimed.** Double approval and
  overlapping cron ticks are covered; stock allocation is explicitly advisory
  and not a lock, so no test pretends otherwise.

### Transcription rate set by Auratel (2026-11-12)
- New DB-backed cases AURA-RATE-01…07 in `scripts/e2e/run-aura-webhook.ts`: signed rate stored and active; wrong signature → 400 and no row; non-integer, zero or over-cap → 400; `at` outside ±5 min or missing → 400; same price re-posted → idempotent; older `at` → 409 `stale_rate`, rate unchanged; secret unset → 503.
- **Not run yet:** `test:db` needs a local Postgres. Typecheck, lint and `test:unit` (247/247) pass.
- Live, non-writing checks through the sandbox tunnel: unsigned → 400 `bad_signature`; signed `paisePerHour:0` → 400; signed stale `at` → 400.

## Top-up popup (2026-11-12)

- `CRED-POPUP-01` (paid/cancelled mapping, bad amount dropped) and `CRED-POPUP-02` (wrong/lookalike origin, no config, wrong source, non-object, `paymentId` injection, unknown status → ignored) in `run-credits.ts`. `test:unit` all pass; typecheck + lint clean.
- Not automated (no DOM test tooling): opening the popup, blocked-popup fallback, refresh on close. Manual browser check pending with the owner.

## ERP audit fixes (2026-12-02)

Run against a local Postgres (`rdi-test-pg`, database `rdilocal`).
- `test:unit`: all pass, now including `check-action-auth` (158 actions) and
  `check-page-auth` (85 pages), and new `run-timezone.ts` (TZ-01: on a UTC
  server `register()` makes day/month start at IST midnight).
- `test:db`: all 13 suites pass. New `run-stock.ts` (STK-01 numeric batch codes
  past B-99999; STK-02 ready = age/return, not `stage`; STK-03 two concurrent
  deliveries both deducted). `run-db.ts` TC-DBQ-06 extended: a balance payment
  on an accepted quotation books onto the same order without resetting its
  queue stage. `run-allocation.ts` ALLOC-08 now uses `readyBatchWhere` instead
  of an inline copy of the old `stage: "ready"` filter.
- Manual local smoke: 12 changed pages 200 as Admin; 11th bad login → locked;
  cron sweep without key → 401.

## Auratel call capture → quotation, end to end (2026-12-02, local)

Local app on `rdilocal`, local-only keys. Script:
`scratchpad/e2e-aura.sh` (not committed — uses local test keys).
1. Signed rate push ₹39/hr → 200. 2. Signed credit webhook ₹100 → 200.
3. `/quota` → allowed, 9230 s. 4. Call payload → `/leads/import` 201, lead on
`qualified`, `zoneId` kept in `extra`. 5. `/usage` 287 s → 311 paise; replay
idempotent. 6. `/cron/sweep` → 1 quotation auto-drafted.
7. As Admin through the real server actions, review gate ON: submit →
`in_review`, approve → `approved`, PDF 200 (404 KB), mark sent (WhatsApp) →
`sent`, ₹30,000 UPI recorded + approved → order created, lead `won`;
₹56,000 cash recorded + approved → same order, 2 ClientPayments + 2 cash-in
entries, queue stage unchanged.
- **Bug found at step 6:** the draft priced `6"H` at ₹9 for a `6"` call. Fixed
  (`bestLabelMatch`), new TC-LI-07; re-run drafted `6"` × 2000 @ ₹43 = ₹86,000.
- Feature-doc sweep (15 docs) found DIE-02, DIE-05, OS-03, OS-07 defects —
  fixed; DIE-02 and OS-06/07 tests extended. Weak tests still open: PAY-01
  counts ClientPayment not CashEntry; quota 299/301 s boundary; ALLOC-09
  override branch; zone-pricing criteria 4–5.
- Full run after fixes: typecheck, lint (0 errors), `test:unit`, all 13
  `test:db` suites pass. `run-transcription` needs an empty credits ledger —
  delete the e2e script's `pay_LOCALE2E_*` / `c-local-e2e-*` rows before it.

## WhatsApp via WASI + quotation videos (2026-12-07, local)

Local Postgres `rdilocal`; WASI stubbed (`https://wasi.test`).
- New `run-wa-videos.ts`: 32/32.
  - WAV-01: upload validation (MP4 bytes, 16 MB, empty).
  - WAV-02: params; a missing value refuses the send.
  - WAV-03: public media route (live, unknown, wrong-name and expired tokens; https-only URLs).
  - WAV-04: "Quoted" doesn't start videos, a quotation send does (15 h, opt-out skipped).
  - WAV-05: the tick sends each step's video via WASI; next step due in 33 h; a replaced video's new URL is used; a video step without its video is refused.
- `run-db.ts` TC-DBW-05 rewritten for the WASI payload (`client_id`, template name, named params, missing param refused). 130/130.
- All other DB suites pass. **Pre-existing:** `run-pricing` RATE-08/09/10 and `run-rbac` QUOTE-01 fail on `rdilocal` because it holds a third brick size `6"H`, and both tests pick "the first size whose label digits are 6" (they get `6"H`, which has no zone prices). This is test-data/fixture fragility; pricing code is unchanged.
- `check-action-auth` and `check-page-auth`: PASS (new actions and pages gated).
- Not covered by an automated test: `sendQuotationOnWhatsapp` itself (it needs a session). Its pieces are covered (params, media copy, quote-sent trigger).

## WhatsApp automation flows + chatbot replies (2026-12-12, local)

Local Postgres `rdilocal`; WASI stubbed.
- New `run-wa-flows.ts`: 66/66.
  - FLOW-01: an event starts only its flows and stores the context; a second event restarts with the new context; opt-out skipped; `triggerWaEventSafely` never throws.
  - FLOW-02: every field resolves (IST dates, Indian grouping, balance after approved payments, delivery → order → quotation, latest-quotation fallback).
  - FLOW-03: the tick fills a payment flow's template from the payment plus fixed text, and sends to a won lead when the switch is off; a missing record refuses the send without calling WASI.
  - FLOW-04: winning a lead stops sales flows but not after-sale flows; the send gate agrees.
  - FLOW-05: save-time mapping check (auto-map by name, fixed text, field-per-trigger).
  - BOT-01: payload parser (Meta shape, flat envelope, wrapped value, status events, own echoes, stable id for id-less payloads).
  - BOT-02: rule matching (contains/exact/Tamil, fallback last, order).
  - BOT-03: webhook end to end (bad signature 401; reply recorded; flow stopped; text reply; redelivery ignored; 12 h repeat guard; STOP opts out with no reply; unknown number ignored).
- Test fixed, not code: FLOW-01 compared JSON objects, but JSONB reorders keys, so it now compares fields.
- `run-wa-videos` 32/32 (moved to `triggerWaEvent`). `run-db` 130/130. `run-offline` 139/139. All other DB suites pass. `test:unit` and both auth checks PASS.
- Pre-existing failures:
  - RATE-08/09/10 and QUOTE-01 (the `6"H` fixture, as before).
  - **New, data-driven:** ALLOC-08 now fails 3 checks. It assumes no other ready stock for the first brick size, but `rdilocal`'s seed batches B-000..B-005 (produced 27 Nov–2 Dec) have since passed curing. Allocation code is untouched.
- Browser, local production build:
  - Created a payment flow: placeholders auto-mapped, preview filled, the unmapped `cement_bags` was blocked until fixed text was given, and the steps saved.
  - Changing the trigger to a stage was refused with the server's own message.
  - A chatbot rule needed keywords, then saved.
  - The unsigned webhook got 401.
  - "Customer accepted" on a seeded quotation moved the lead to Won and started the after-sale flow with `{quotationId}`.
- Fixed during the browser check: the wait-unit dropdown was full width; leaving an after-sale trigger now re-ticks "stop when won/lost".
- Not verified: a real WASI delivery (payload shape unknown) and a real send.

### 2026-12-14 — Video upload progress bar

- Fresh local test DB (`rdi-test-pg2`, port 55433; the old `rdi-test-pg` had schema drift, left untouched): `run-wa-videos` 32/32, `run-wa-flows` 66/66. `tsc` and eslint clean.
- Browser, local dev server: uploading an 8.6 MB MP4 showed 0% → 5% → 100% "Saving…", then the card appeared with no error.
- Not verified: progress on a slow real network (localhost finishes almost instantly); checked on the live site after deploy.

### 2026-12-14 — Mark-as-sent flow trigger, WASI envelope, red progress bar

- New: `FLOW-06` (channel rule + enrolment with `{quotationId}`), `BOT-04` (WASI's exact `message.received` envelope from its source: sender/id/text/time; a reply stops the flow; Tamil STOP opts out). `run-wa-flows` 72/72.
- `npm test` exit 0: typecheck, eslint 0 errors (17 old warnings in untouched files), all unit and DB suites, 0 failures.
- Browser, local dev server: Mark as sent (WhatsApp) on a lead quotation → lead enrolled in "Quotation videos", first message due in 15 h. With no steps in the flow, nothing enrols (correct). Upload bar fill rgb(225,29,44) on slate track, 0% → 100% → "Saving…".

### 2026-12-23 — Auratel credits card + payment URL

- `tsc` clean; `run-offline` 139/139, `run-nav` 50/50, `run-credits` 43/43, `check-page-auth` PASS (88 pages).
- Live before the change: the card existed on crm.rdbricks.in, filed under "Automation". Auratel's `/admin/owner/billing/rd-credit` 307s to Auratel login (page exists).
- Not verified yet: the new card live, and a real top-up end to end (both wait on the container restarts).

### 2026-12-23 — Transcription on/off switch

- Local test DB (`rdi-test-pg2`, 55433, schema pushed): `run-transcription` 45/45 incl. TX-10 (off denies with `transcription_off` despite a 2h balance) and TX-11 (back on allows). `run-credits` 43/43. `run-aura-webhook` 42/42 twice; the first run after the DB start threw once in AURA-CREDIT-01 and did not repeat.
- `tsc` and eslint clean.
- Live 2026-12-23: Auratel worker → RD `/quota` with the new key: HTTP 200, `allowed:true`, ₹187.20 / 4300 paise/hr. Rate push: "already current". Live build contains the credits switch card and the Settings "Auratel credits" card; container env has the new `AURA_PAYMENT_URL`. Not checked by hand in the browser (it would not load pages) and no real top-up made.

## Backfilled call leads keep their real date (2026-12-29, local)
- `scripts/e2e/run-lead-backfill.ts`: 14/14 (AC1–4).
- Regression: run-aura-webhook 42/42, run-transcription 45/45, run-wa-flows 72/72, test:unit all green, tsc clean.
- Found on the way: the local test DB lacked `Settings.transcriptionEnabled` (added 2026-12-23), so run-transcription (5) and run-wa-flows failed before this change too. Fixed with a local-only `prisma db push`.
- Open test debt: FLOW-03 is not isolated. Any other active `payment_approved` flow in the DB (the local "Payment thank-you" example) adds a send. It passes with that flow paused.

## One person, one lead (2026-12-29, local)
- `run-lead-backfill.ts` BF5 (phone matching) and BF6 (older calls fill blanks only): 28/28; 7 fail on the previous code.
- Regression: run-db 130, run-actions 229, run-permissions 79, run-wa-flows 72, run-transcription 45, run-aura-webhook 42, run-alerts 12, test:unit all green.
- Missed the first time: the backfill trial used distinct callers, so repeat calls in two number formats were never exercised. ~150 duplicate leads reached production before the run was paused.
