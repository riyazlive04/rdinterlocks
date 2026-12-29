# Changelog

Branch `feat/lead-intake-quote-review`, 2026-11-02.

Commits predate the `feat(<name>):` convention, which applies from here on.
They are grouped by feature rather than renamed — rewriting verified history
to fix commit titles is not worth the risk.

## Built

### One person, one lead: match imports by phone — 2026-12-29
- `importLead` falls back to the last 10 digits of the phone when the contactKey is new (converted leads excluded). Auratel hashes the number as written, so "98…" and "9198…" were two leads.
- A backfilled call older than what the lead reflects only fills blanks. Doc: features/lead-backfill-dates.md.

### Backfilled call leads keep their real date — 2026-12-29
- `importLead`: a new lead from a call older than 24 h (`extra.callStartedAt`) is dated at the call (createdAt, stageEnteredAt) and never starts a stage-entry WhatsApp flow. Fresh calls and other sources unchanged.
- Why: Auratel's 2026-11-03 to 2026-12-29 gap is being re-sent (~7,100 calls). Doc: features/lead-backfill-dates.md.

### Auratel credits: Settings card + payment URL — 2026-12-23
- Settings: credits moved out of "Automation" into its own "Billing" group as "Auratel credits"; subtitle no longer claims RD sets the rate.
- Top-up failed: the VPS `AURA_PAYMENT_URL` was a dead trycloudflare quick tunnel, and Auratel production had no `RD_EXTERNAL_BILLING_*` keys. VPS `app.env` now points at `https://auratel.sirahdigital.in/admin/owner/billing/rd-credit` and has a dedicated `auratel` API key (backup `app.env.bak-2026-12-23-aura-credits`). Deployed 2026-12-23: RD image rebuilt + restarted (rollback container `rdi-app-old-20261223`, image `rdi-app:pre-2026-12-23`); Auratel `RD_EXTERNAL_BILLING_*` set (backup `.env.production.bak-rd-billing-20261223`), api+worker recreated on the same image. Also the on/off switch (column added to the VPS DB after backup `backup-2026-12-23-pre-transcription-switch.dump`).

### WhatsApp automation flows + chatbot replies — 2026-12-12 (uncommitted)
- Sequences renamed "Automation flows". New triggers: quotation accepted, payment approved, delivery done (plus stage, quotation sent, manual).
- Step builder: waits in minutes/hours/days, each template placeholder mapped to a CRM field or fixed text, live preview, video picker.
- Per-flow "stop when won/lost"; after-sale flows keep sending to won leads.
- Chatbot replies: keyword/exact/fallback rules answering incoming WhatsApp messages via a signed WASI webhook.

### WhatsApp via WASI + quotation videos — 2026-12-07 (uncommitted; deployed to VPS)
- Sender switched from direct Meta to WASI: named template params and a media header URL.
- "Send on WhatsApp" on the quotation send list: sends `quotation_shared` with the PDF, marks the quotation sent, and starts "quotation sent" sequences.
- WhatsApp → Videos library (upload, preview, replace, delete). A step with a video template picks its video.
- New sequence trigger "When a quotation is sent on WhatsApp". "Sync from WASI" on the Templates page.
- Quotation PDF delivery terms changed to 4–5 working days.
- 12 Tamil templates submitted to Meta via WASI (`welcome_message_v2` approved).

### VPS self-host — 2026-12-02 (uncommitted)
- `Dockerfile`, `.dockerignore`, and `pdf-render.ts` gained a `CHROME_NO_SANDBOX` flag.
- Deployed to 200.141.5.181 with Postgres 17 holding a copy of the production data, plus Caddy HTTPS.

### Owner requests — 2026-12-02 (uncommitted)

- **Avg bricks per bag**: Production tiles + table column, new-entry form,
  daily sheet (per row + total), owner and supervisor dashboards
  (`bricksPerBag` in lib/stock.ts).
- **Tippers & lorries**: new vehicles were being saved as Vendors, so they only
  showed in AVM. "+ Add tipper / lorry" on the tipper-load and loading forms
  (`addTipper`, gated tipper|loading); Settings label "Tippers & lorries";
  vendors page points vehicles to the right place. Test run-tipper-lists.ts.
- **Dashboard alerts**: see features/dashboard-alerts.md. New column
  `Settings.alertLimits` (additive; production push pending).
- **Quotation PDF**: rebuilt to the owner's 2026 format (Tamil + English pages).

### Call-capture → quotation fixes — 2026-12-02 (uncommitted)

Found by running the Auratel flow end to end on the local stack.
- **Spoken brick size matched the wrong product.** `6"` from a call became
  `6"H` (substring match, longest label won), so auto-drafted quotations priced
  the hollow brick (₹9 instead of ₹43 in the test zone). `bestLabelMatch` in
  `lib/leads-import.ts`: exact match first, then the longest label inside the
  spoken text, a label containing the spoken text only if it is the only one.
  Leads already imported in production keep their old `brickSizeId`.
- **Die codes:** `Die N` from the highest number + 1 (`lib/die-code.ts`), not
  the row count, which repeated a code after a delete. `createDie` and
  `deleteDie` are single transactions. Reopening a die side is refused while
  another side of that die is running.
- **Order status:** legacy `open`/`partial` show as Active and `complete` as
  Completed (were labelled "Cancelled"); a legacy `complete` order is no longer
  re-derived as open.

### ERP audit fixes — 2026-12-02

Critical fixes from [AUDIT-2026-12-02.md](AUDIT-2026-12-02.md). No schema change.

- **Auth:** `requireArea` on `createVendorPayment`/`deleteVendorPayment` (tipper),
  `createRegisterRow`/`setOrderStatus` (sales). Dead `payRegisterRow`/`updateRegisterRow`
  deleted. `check-action-auth`/`check-page-auth` now run in `test:unit` (and CI).
- **Login:** 10 attempts per name / 30 per IP per 15 min → `?error=locked`.
- **Lead delete:** owner/manager only; button hidden for others.
- **Time zone:** `src/instrumentation.ts` sets `TZ=Asia/Kolkata` at server start —
  Vercel runs UTC, so "today" began at 05:30 IST.
- **Cron:** `authenticateCron` accepts `CRON_SECRET` (what Vercel sends) or
  `CRON_API_KEY`; tick uses it; sweep scheduled in `vercel.json`.
- **Stock:** ready stock derived from batch age everywhere (`readyBatchWhere`) —
  fulfilment, supervisor panel and the allocation guard read a `stage` column
  nothing advanced. Delivery stock writes are atomic `decrement`/`increment`.
  Batch codes computed numerically (`nextBatchCode`; text sort repeated B-1000).
  New batches take the production date as `producedAt`.
- **Money:** second quotation payment books onto the existing order instead of
  throwing; negative employee payout refused; deleting a cash entry also removes
  its vendor payment / loading charge; vendor-payment delete is one transaction.
- **Attachments:** 4 MB cap + `serverActions.bodySizeLimit` (was a 1 MB default,
  and 5 MB exceeded Vercel's 4.5 MB).
- `resolveStageBySlug` takes `tx` inside the activity transaction.
- Quote signature must be a full base64 image data URL (was a prefix check
  feeding the Chromium PDF HTML).

### Transcription credits (Aura integration, RD side) — 2026-11-11

Prepaid balance Aura draws from to transcribe RD's calls. ₹35/hour, billed
per second via `ceil(seconds × paisePerHour / 3600)`. RD is the only source
of truth; Aura pre-checks `/quota` and reports after via `/usage`.

- `TranscriptionRate` + `CreditLedger` + `TranscriptionAudit` added
  (schema is additive). `CreditLedger.externalRef` is `@unique` so the
  Razorpay callback and its webhook can't double-credit a payment.
- `GET  /api/v1/transcription/quota` — balance, seconds remaining, `allowed`.
- `POST /api/v1/transcription/usage` — one negative-paise row, idempotent on `callId`.
- Both endpoints: per-IP + per-key rate limits, auth-failure brute-force
  guard, audit row per request (bodies kept only on rejects/errors).
- Online top-ups route through **Auratel's** Razorpay account, not RD's
  (RD holds no merchant account). `/credits` posts to `/credits/pay`,
  which server-side signs a 10-minute intent over the amount and 303s
  the admin to `AURA_PAYMENT_URL` with `?rupees&exp&sig`. Auratel
  verifies the intent, captures via Razorpay, posts an HMAC-SHA256-signed
  credit to `/api/v1/payments/aura/credit`, which writes a `topup` with
  `externalRef = <razorpayPaymentId>`. Shared secret is
  `AURA_PAYMENT_WEBHOOK_SECRET` — deliberately separate from
  `INTEGRATION_API_KEYS` so a leaked lead-ingest key can't credit the
  balance. Idempotent via the unique `externalRef` index.
- `/credits` admin page: balance tile, rate editor, Aura pay form (shown
  when `AURA_PAYMENT_URL` is set) with an offline-record fallback, 50-row
  ledger. Return handshake: `?paymentId=` triggers a success banner if
  the ledger row has landed, otherwise a "crediting…" banner with a
  `<meta refresh>` every 3s. Admin-only via `requireAdmin()`.
- `scripts/e2e/run-aura-webhook.ts` (in `test:db`): six DB-backed cases
  — happy path, bad signature, missing fields, replay idempotency,
  unconfigured secret — exercising the real handler against a local DB.
- `src/lib/leads-import.ts`: a top-level `extra` object in `/leads/import`
  is now **flattened** into `lead.extra`, not nested — so Aura's
  `transcriptionSkippedReason` hint lands at the expected path.
- Auth reuses `INTEGRATION_API_KEYS` with a new `aura-prod:` label.
- 23 unit tests for the paise/rupee math and Razorpay signature
  verifiers (`run-credits.ts`), plus `TC-LI-06` pinning the `extra` flattening.
- Spec: `build-docs/features/transcription-credits.md`. Aura handoff:
  `build-docs/aura-agent-prompt.md`.

Open: `db push` of the three new tables + `externalRef` against the live
DB (not run yet — schema push needs owner confirmation per `MEMORY.md`);
Razorpay keys (`RAZORPAY_KEY_ID`/`SECRET`/`WEBHOOK_SECRET`) must be set
for online top-ups; the dev server must be restarted so the regenerated
Prisma client loads at runtime.

### Team merge: `Employee` folded into `User` — 2026-11-10
One person is one row. `User` gained `jobTitle`, `payType`, `payRate`,
`payFrequency`, `phone`, `joinedAt`; the `Employee` model is gone and the six
tables that hung off it (attendance, payouts, advances, leaves, worker payouts,
loading works) now point at `User` via `userId`.

The owner's reading was borne out by the data: production had **6 Employee rows
that were the real staff** — Accounts, Manager, Supervisor and three
Telecallers, all with salaries and **no logins** — against **2 generic logins**
("Admin", "Manager"). The same people were being maintained in two places with
nothing joining them.

- Settings → Employees deleted. Settings → Users is now **Team**, carries a
  "Pay & details" block, and moved into the People group.
- `Employee.role` (free text) became `User.jobTitle`; `User.role` stays the
  access level. `personType: "employee"` is unchanged — operators, masons and
  loaders are still separate tables.
- `/employees` lists every active user, not a paid subset: filtering on
  `payRate > 0` would rebuild the split the merge removes.
- `deleteUser` now counts payroll history. Those FKs are nullable, so the
  database's own action is SetNull — without the guard, deleting somebody with
  an unsettled advance detaches the money rather than failing.
- **Migration is hand-written** (`prisma/migrate-employee-into-user.ts`,
  dry-run by default). `prisma db push` would `DROP COLUMN employeeId` ×6 and
  `DROP TABLE Employee`; this does `RENAME COLUMN` in one transaction and
  aborts on ambiguous name matches. **Not yet applied to production.**
- Tests: `scripts/e2e/run-team-merge.ts` (TM-01…TM-06).

### Lead intake webhook — `554eb21`
Provider-agnostic HMAC-signed endpoint at `/api/v1/leads/webhook/[channel]`,
configured entirely through `LEAD_WEBHOOK_CHANNELS`. `LeadWebhookDelivery`
stores every delivery before interpretation, which makes replay possible —
previously a lead lost to a transient Graph error was lost for good.
Leads → Intake shows the log, channel config and per-row replay. Provider
contract written to `docs/lead-webhook-contract.md`.

### Zone pricing — `554eb21`
8 zones, 32 zone prices, 16 minimum-order rules and a base matrix seeded from
the owner's district rate chart. The seeder had never run because it looked up
BrickSize `6"` while the database stores `6`. Added `Lead.zoneId` and a picker.

### Quotation review gate — `554eb21`
`draft → in_review → changes_requested → approved → sent`, off by default.
The PDF is frozen into `QuotationDocument` at submission, so the approved
document is provably the sent one. New `quoteReview` / `quoteSend` areas.

### Role hierarchy, duty presence, payment gate — `e0873ab`
Four roles with strictly downward task delegation. Duty presence replaced the
"rotate every 15 calls" idea after the owner clarified the requirement.
Manager approval of a payment now creates the Order. Per-role dashboards and
the supervisor fulfilment queue.

### Migration and verification — `de3954c`
Schema pushed; spine verified end to end (24/24) and every route exercised as
every role. Telecallers were being redirected from the review queue they were
built to staff — `quoteReview` added to their defaults.

## Fixed

### Found while building
- `resolveQuotationItems` ignored `ZoneBrickRule.minBricks` entirely, so a
  500-brick order to a 60–90 km site quoted at the full delivered rate.
- `convertQuotationToOrder` could accept an expired quotation at stale
  prices: `isQuotationExpired` returns false once the status is no longer
  `sent`, so the guard stopped firing exactly when the row was marked stale.
- The expiry sweep and the printed `validUntil` disagreed; `validUntil` now
  wins, so the system never contradicts the customer's own document.
- A UPI id without an `@handle` rendered an unscannable QR on every
  quotation. Validated on input, refused at render.
- Vercel Cron issues GET; the WhatsApp tick exported only POST.
- `.gitignore` covered `.env` but not `.env.*`, so a backup would have been
  committed with the database password.
- `prisma/seed.ts` wipes 34 tables and the README listed it as a setup step;
  it now refuses to run against a database holding data.
- The role enum in settings named four roles while the form offered six, so
  saving a supervisor threw — the whole new role was unusable.
- The last-owner guard compared against the literal `"admin"` while the count
  covered admin and owner.

### Login names must be unique — `fc775fd`
The name IS the login. Nothing stopped two accounts called "Raj", and
resolution came down to table order — at worst one user lands in the other's
account with nothing on screen to show it.

### Security review — `1c10fb0`
A review of the branch found six issues; all fixed and verified 9/9.
- **Login worked without a username.** An empty name made it a password-only
  match against every active user, owner included.
- **`/api/export` had no area check** — a telecaller could download the whole
  cashbook or the payroll from the URL.
- **Signature-rejected deliveries could be replayed**, laundering a forged
  lead into the system as a genuine provider submission.
- **Sessions could not be revoked** — role and permissions lived in a 30-day
  JWT, so demoting or deactivating someone did nothing to an open tab.
- **A telecaller could take any colleague's lead**, which also defeated
  review routing.
- **The quotation PDF** opened any quotation to any `quoteReview`/`quoteSend`
  holder, unscoped.

Clean on the review: HMAC verification, JWT handling, XSS (every DB-derived
string escaped in the PDF template), SQL/command/path injection, manager →
owner escalation, secret logging, and the task hierarchy.

## Tooling

- ESLint installed for the first time with a flat config — `npx eslint` had
  been fetching a throwaway copy, which is why it never worked.
- npm scripts: `cron:tick`, `cron:sweep`, `webhook:test`, `db:zones`,
  `db:prices`, `db:quote-settings`.
- `scripts/post-lead-webhook.mjs` (reference signer), `run-tick.mjs`,
  `run-sweep.mjs` (scheduler-agnostic invokers for VPS/Task Scheduler).

### Navigation grouped by role — phase 6
33 flat entries over 79 routes, with nothing to tell a new telecaller which
three were theirs. The sidebar and the mobile "More" sheet now group into
Sell / Make / Move / Money / Admin, and a group a role has no business in is
absent entirely — heading and all.

- `groupedNav` is a VIEW over `visibleNav`, never a second filter, so grouping
  cannot grant or withhold a route. `run-nav.ts` NAV-01 asserts set equality
  between flat and grouped output for all six roles, which is what makes the
  change safe.
- A telecaller's sidebar: 6 entries under one heading, down from 29.
- The plan's acceptance said a supervisor sees "only Make and Move". That was
  wrong — `sales` is in their default areas, so hiding it would have been an
  access change and left a page they can open with no link to it. Recorded in
  the feature doc and pinned by NAV-04.
- An item filed under no group falls to the footer rather than vanishing;
  NAV-07 asserts nothing is actually unfiled.

### Outstanding balance and collections — phase 7
Step 10 of the order-to-cash spine: a part payment was recorded and approved,
and then nothing tracked or chased the remainder.

`/collections` lists who owes money, longest overdue first, aged 0-30 /
31-60 / 60+ by order date with a reconciling totals row. Gated on `revenue`,
no new access area.

**Three inconsistent balance formulas were already live and disagreed about
the same client.** Finding them was the real work; the queue is built on the
one definition that replaced them (`src/lib/outstanding.ts`).

- `clients/page.tsx` used `ordered − paid` counting only order-linked
  payments, so it omitted delivery add-ons and returns and reported a client
  as owing money they had already paid as an advance.
- `clients/[id]/page.tsx` used the fuller formula, so list and detail showed
  different dues for one customer. Neither was labelled an approximation.
- **`dashboard/owner-panel.tsx` was the worst:** it summed the due over
  `pendingOrders`, which is `take: 5`. The owner's headline "Due from clients"
  was the balance on the five most recent open orders, not the total, and
  understated receivables with nothing on screen to say so.

Also: ageing is FIFO over orders (money settles the oldest bill), the buckets
always sum to the balance, and an overpayment is now shown as a credit instead
of being hidden behind `Math.max(0, balance)`. The clients list no longer
loads every order, item, delivery and payment of 50 clients to add up two
numbers — six aggregates serve any number of clients. One behaviour change
worth naming: the "N orders" pill no longer counts cancelled orders.

Tests: scripts/e2e/run-collections.ts, 73/73.

### Stock allocation against orders — phase 8
Built **differently from the plan**, which proposed holding stock per order in
a reservation table. Two findings changed the design:

1. The allocation already existed, sixty lines inline in `fulfilment/page.tsx`
   — ready stock was already handed down the queue oldest-first, so the
   plan's "two orders can both be promised the same pallet" was already
   half-solved on that one screen.
2. A stored reservation would need keeping in step with order creation,
   cancellation, partial dispatch, stage reversal and manual stock
   corrections — six writers to one derived number, which is the risk the
   plan itself flagged.

So allocation is **derived on read** (`src/lib/allocation.ts`), holds nothing,
and cannot drift. "Release on cancellation" and "partial dispatch" stop being
rules anyone has to implement. Nothing was added to the payment-approval
transaction, so an approval can still never fail because the godown is short.

What the extraction fixed:
- **The dashboard and the queue disagreed.** `supervisor-panel.tsx` showed the
  whole ready total as available while `/fulfilment` showed most of it already
  committed. Both now read the allocator; the tile reads "N free · N
  committed".
- **A shortfall now names who is holding the stock** (`blockedBy`), instead of
  a bare number that meant reading the whole queue to explain.
- **Dispatch can be refused** when a delivery would take an earlier order's
  bricks — behind `Settings.stockAllocationEnforced`, **off by default**,
  because the failure mode of a wrong check is that dispatch stops.
  Owner/manager can override; the override is written onto the delivery.
  `updateDelivery` checks only the *increase*, since the existing quantities
  are already drawn down.

Not a lock, and the feature doc says so: two people dispatching in the same
second can both pass. Accepted for one supervisor and one godown.

Schema: one additive `Settings.stockAllocationEnforced Boolean @default(false)`.
`migrate diff` showed a single ADD COLUMN, no DROP. **Applied to the throwaway
database only — not pushed to production.**

Tests: scripts/e2e/run-allocation.ts, 51/51. ALLOC-10 carries a verbatim copy
of the original page logic and compared 591 order allocations across 200
generated scenarios with zero disagreement — the refactor is checked against
the behaviour it claimed to preserve, not just against itself.

### Testing gaps closed, and CI
Every gap recorded in TESTING.md is now closed. **626 assertions, 0 failures**,
run against a throwaway Postgres and again from an empty database.

- **`run-rbac.ts` had never been executed** — it was type-checked only. Run
  end to end: 50/50.
- **`run-db.ts` tested a retired code path.** `TC-DBQ-06` called
  `convertQuotationToOrder` directly, which no user can reach since the
  payment gate landed, so a regression in the gate would not have shown up.
  Rewritten to drive sent → payment recorded → manager approves → order,
  keeping every original assertion and adding the gate's own: a claim banks
  no money and creates no order, approval writes exactly one cashbook entry,
  a second approval double-counts nothing. 105 → 121 assertions.
- **Stage transitions and task delegation were untested.** Server actions
  cannot be driven over HTTP from a script, so the *decisions* were extracted
  into pure functions — `decideStageChange`, and `canCreateTaskFor` /
  `canUpdateTaskStatus` / `canReassignTask` / `canDeleteTask` — and the
  actions now call them. `run-actions.ts`: 135/135, including the full 4×4
  stage matrix and the assignee-may-complete-but-not-delete pair.
- **CI** (`.github/workflows/ci.yml`): typecheck, lint, both suite groups and
  the build, on every push and PR, against a disposable Postgres service
  container. CI holds no secrets.
- npm scripts: `typecheck`, `test:unit`, `test:db`, `test:pdf`, `test`,
  `test:seed`.

**A real footgun found while wiring CI.** Every suite guards on
`DATABASE_URL`, but `prisma db push` and `prisma migrate` connect through
**`directUrl`**, and `.env` points `DIRECT_URL` at live Supabase. Overriding
`DATABASE_URL` alone passed every existing guard and would have pushed the
schema to production and then run `prisma/seed.ts`, which truncates 34 tables.
`scripts/guard-local-db.mjs` now requires both urls to be local and fronts
`npm run test:seed`.

### Open questions resolved, and one bug found on the way
Three of the items waiting on a decision could be settled without one.

- **`changePassword` changed the wrong user's password.** It loaded
  `findFirst({ where: { role: "admin" } })` and edited that row. So a manager
  changing "their" password was editing the owner's account — not an
  escalation, since they still had to know the owner's current password, but
  their own password never changed and nothing on screen said so. And if the
  sole owner's role string was `owner` rather than `admin`, the lookup matched
  nobody and the page threw "No admin user found". Now operates on the session
  user, re-read from the database. Found while raising the minimum, not
  reported by anyone.
- **Password minimum raised to 8 for owner/admin/manager**, kept at 4 for
  supervisor/telecaller/staff. A password is the only factor left since the
  username bypass closed, and a full-access account can read the cashbook and
  payroll and create logins — but a supervisor tapping a short code into a
  tablet beside the machine is not the account worth hardening, and forcing 8
  there puts it on a wall. `minPasswordLength` / `passwordProblem` in
  `lib/roles.ts` drive the forms and the server actions from one rule, checked
  against the role being *granted*, so promoting a supervisor to manager
  cannot carry a 4-character password onto a full-access account.
  **Login is unchanged** — existing short passwords keep working and the rule
  bites on the next change. Whether to force a reset is still open.
- **`masonRate` = 0 is now visible instead of silent.** Settings → Price
  matrix counts the priced combinations missing a mason rate or production
  cost, names them, and says what each gap breaks (zero payouts; margin
  reading as the full sell price). The figures themselves still have to come
  from the owner.

Tests: `PW-01` in run-actions.ts. 154/154.

### Die register — phase 10
Resolves the `Die` / `DieUsage` open question. The owner's ruling: keep the
tables and let the manager or supervisor maintain them.

`/die` lists every die, both its faces, bricks pressed per face and cost per
1000. A die goes in on side 1, is flipped to side 2 when the first face wears,
and is retired when the second goes. A costed purchase books a `CashEntry` +
`Expense` under "Mould (Die)".

**Ported from `origin/feature/register-dies-avm-tipper-pl`** rather than
written — that branch already had a working screen and the domain logic is
sound. **What it did not have was any authorization: none of its four server
actions called `requireArea` or `requireSession`.** A server action is a
public HTTP endpoint whether or not a link points at it, and the security
review on this branch found exactly that hole in `/api/export`. The gates
added on the way in:

| Action | Gate |
|---|---|
| View, register at no cost, flip, retire, reopen | area `die` (new; supervisor default) |
| Register **with a cost** | `die` **and** `expense` — it books money |
| Delete | `isFullAccess` — it removes the expense *and* its cash entry |

Also wires `reopenDieSide`, which existed in the source branch's actions but
was never passed to the view, and hides the delete control from a supervisor
rather than showing it and refusing.

No schema change — both models were already declared. `migrate diff` is empty.

Tests: scripts/e2e/run-die.ts, 46/46, including the money unwind (DIE-07
asserts no stranded `CashEntry`, the production incident in MEMORY) and the
three authorization gates. Verified over HTTP: manager sees the page with the
delete control, supervisor sees it without, telecaller is redirected.

### Permission center — phase 11
One screen showing every login against every area, with each cell a toggle.

**What already existed and was NOT rebuilt:** Settings → Users & access
already created logins, set roles, disabled accounts and granted areas one
checkbox at a time. Both owner and manager can use it; only an owner can
grant owner rank or edit an owner. That editor is unchanged in behaviour.

**What was missing:** it edits one user at a time, so the question people
actually ask — *who can see the cashbook?* — meant opening every login in turn
and remembering. Now it is one column.

- `/settings/permissions` — users down the side, 22 areas across the top,
  grouped Sell / Make / Move / Money / Admin so the columns read in the same
  order as the menu the grant controls. Optimistic toggles that roll back and
  show the reason if the server refuses.
- **Areas now carry a group.** `PERM-01` asserts every area is in exactly one
  group and that no group names a non-existent area — an ungrouped area would
  simply not render and would look identical to a revoked grant.
- **The per-user editor is grouped too**, with an all/none shortcut per group,
  since "this person does the money side" was four separate clicks.
- `setUserArea` is one narrow action rather than a reuse of `updateUser`.
  `updateUser` takes name, role, permissions and active together, so driving a
  single checkbox through it means the browser sends the whole user back — a
  stale tab could revert a rename or re-enable a login somebody just disabled.
- Refusals: not a real area key, a subject who is an owner when you are not,
  a full-access subject (no per-area grants are stored for them), and
  yourself. The rules moved to `lib/roles.ts` as pure predicates
  (`canAdministerUser`, `canConferRole`, `canSetUserAreas`); the existing
  asserts in `settings/actions.ts` now delegate to them, so the screen and the
  action cannot drift. Rows the signed-in user may not change render disabled
  with the reason, rather than being offered and then refused.

Tests: scripts/e2e/run-permissions.ts, 79/79. Verified over HTTP with real
sessions: owner and manager get the grid, a manager sees the owner's row
locked, a telecaller is redirected, the manager row shows "everything" rather
than 22 checkboxes, and all five group headers render.

**npm test: 754 assertions, 0 failures, exit 0.**

### Rate chart updated from the 2026-11-03 sheet
Source: `AREA RATE RD BRICKS.pdf- Google Sheets.pdf`.

**Every price is unchanged.** All nine bands match what was already seeded, so
no quotation had been priced wrongly by a *rate*. What the new sheet corrected
was which band a place sits in — and that is where the money was:

- **Dindigul moved from 110-160 km to 160-300 km.** 6" Room ₹55 → ₹58, 8" Room
  ₹67 → ₹73. The old transcription under-quoted every Dindigul job by
  ₹3-6/brick; on 5,000 bricks that is ₹15,000-30,000.
- **New band: Karnataka (customer's own transport), ₹44/₹54** — previously
  unquotable. *Assumption flagged:* "Transport own" is read as the customer
  arranging their own lorry, because ₹44/₹54 sits just under the 0-20 km band
  and far below 300 km+ (₹61/₹78), which only works if no delivery is being
  paid for. If it means RD sends its own vehicle, the row is wrong.
- **The 160 km+ "conflict" was never a conflict.** MEMORY recorded that the
  v2.0 chart said one flat ₹58/₹73 while the data also had a 300 km+ band at
  ₹61/₹78, and asked for a ruling. The new sheet lists both rows explicitly as
  separate bands. Both were right.
- The two far bands now **name their districts** instead of reading "Other
  districts", and six area names the sheet carried were missing: Poonachi and
  Chennampatti (0-40), Chinnappampatti (40-60), Kannakurichi (60-90),
  Salem Puthuchathiram / Thingalur / Pasur / Vellakovil (90-110),
  Uthangarai (110-160).

**Renames are done in place.** The seeder upserts on `name`, so a renamed zone
would be created fresh and the old row left orphaned — still holding its
ZonePrices and still offered in the zone dropdown. `ZoneDef.renameFrom` makes
it rename the existing row, keeping its id and any quotation history. Verified
9 zones before and 9 after, with a dry run that reports renames rather than
implying a duplicate.

**The chart is now transcribed twice** — once as the app's data, once in
`scripts/e2e/run-pricing.ts` read off the PDF independently — and compared cell
by cell. A mistyped digit fails nothing on its own; it produces a plausible
wrong price found only after the customer has the document. RATE-08 also prices
all nine bands through `resolveQuotationItems`, the path a telecaller takes.

Still not on the sheet, so still unresolved: **Godown** (only C and R columns,
so it stays unquotable), **6"H** (falls back to the flat matrix), and
**masonRate / productionCost** — the sheet is sell-side only, so a new chart
will not fix those.

**Applied to the throwaway test database only — production untouched**, per the
instruction not to move to production yet.

Tests: scripts/e2e/run-pricing.ts, 226/226. npm test: 980 assertions, 0
failures, exit 0.

### Task priority and progress — phase 12
**Tasks were already assignable, and that was verified before anything
changed.** Work travels strictly down the chain with reassignment, completion,
a parked reason, deletion and three views. Confirmed live over HTTP as each
role: an owner is offered managers, a manager is not offered an owner, a
telecaller is offered nobody and gets no create form.

What a task could not say was how urgent it is, or whether anyone had started.

- **Priority** — urgent / high / normal / low, default normal, with the
  consequence spelled out in the dropdown ("Drop everything — production is
  stopped"). Settable by the assignee **or** a senior: the assignee is usually
  the person who discovers something is urgent, and a senior can correct it.
- **Progress** — `open → wip → done`, with `startedAt`, so "nobody has picked
  this up" is finally distinguishable from "in progress". One tap walks a row
  forward; a half-filled box means started.
- **Sort** — overdue, then priority, then due date. Overdue outranks urgent
  deliberately: a missed deadline is already a failure.
- **Filter** — Everything / Urgent only / Overdue / Not started.

**A live bug fixed on the way.** `wip` is not a new invention — the production
database still defaults `Task.status` to it, a value predating the schema. The
tasks page treated those rows as not-done and listed them, while **all three
dashboards filtered `status: "open"` exactly and hid them**. So an in-progress
task was invisible on every dashboard. All four queries now ask
`status: { not: "done" }`, which raises the open and overdue counts on the
owner, supervisor and telecaller panels. TASK-15 runs the old filter beside the
new one and asserts the old one saw fewer, so the bug is demonstrated rather
than just corrected.

Deliberately **no one-step-at-a-time rule** here, unlike the fulfilment stages:
that rule exists because an order marked dispatched that was never made reads
as sent to the office, whereas a task marked done is visible to whoever
assigned it. A five-minute job can go straight to done.

Schema: `priority` and `startedAt` plus one index — additive, `migrate diff`
showed no `DROP`. **Applied to the throwaway test database only.**

Tests: run-actions.ts 154 → **229/229**. npm test: 1,055 assertions, 0
failures, exit 0. Caught one real defect during the live check: a non-function
export (`TASK_STATUS_VALUES`) in a `"use server"` file 500'd the whole page —
found by rendering the real screen, not by the unit suites.

### Lead intake webhook — direction resolved
The owner supplied the endpoint and secret (2026-11-03). The provider
**pushes** to us on channel `metarelay`, so `lib/facebook-feed.ts` (the pull
relay) is not needed for this.

Configured in `.env` → `LEAD_WEBHOOK_CHANNELS`. **The secret is only in
`.env`, which is gitignored; it is in no commit.** Verified end to end against
a local server: a signed delivery returns **201** and creates the lead; a
forged signature, a missing signature and an unknown channel all return
**401**.

**Open question raised, not assumed away:** the endpoint is
`https://sirah-crm-tfvi.vercel.app/...`, a **Vercel** URL whose path is this
app's own webhook route — which contradicts the recorded "local now, VPS
later, not Vercel" decision. Either this app is deployed to Vercel after all,
or `sirah-crm` is a separate relay forwarding to it. Needs confirming before
the channel is treated as live.

### Task extensions — phase 13
Five additions to the task model: **categories, checklists, notes, files and
recurrence.** One feature doc, because they share one permission model, one
impact map and one test suite.

- **Category** — a fixed list of six, not free text. A typed tag becomes
  "Production", "production" and "Prodcution" inside a week and then answers
  nothing. `null` stays legal.
- **Checklist** — ordered rows, not a blob, so progress is countable and
  ticking one line cannot clobber another's write. `order` comes from the
  current maximum, so deleting a middle step never collides.
- **Notes** — append-only thread, distinct from `statusReason` (which answers
  "why stuck now" and is overwritten). The author's name is snapshotted, since
  the relation is `SetNull` and a departed colleague's note would otherwise
  read as "someone".
- **Files** — bytes in the row, as `QuotationDocument` already does, because
  there is no object storage and no persistent disk.
- **Recurrence** — the next occurrence is created **on completion, never by a
  clock**. Not only because there is no scheduler, but because a clock-driven
  routine nobody completes *stacks up*: forty-two copies of "sweep the yard"
  would ruin the one screen meant to say what needs doing. One open occurrence
  at a time. The cost is stated in the doc: a missed week is not recorded as
  missed.

**Security is most of the file feature.** An allow-list, never a block-list —
HTML, SVG and XML can execute in this origin and are refused outright. Only
images and PDF are served inline; text and CSV are forced as downloads so a
file whose bytes contain markup cannot run even if its declared type lied.
Filenames are sanitised **on the way in and again on the way out** (path
traversal both ways, CRLF, quotes, semicolons), because the name reaches a
`Content-Disposition` header. The real buffer length decides the size, not the
browser's claim. And the download route **authorises**: a cuid is unguessable
but it is not a permission — the security review found that exact mistake
twice on this branch — so it runs `canViewTask` and returns **404, not 403**,
for both "no such file" and "not yours", so ids cannot be enumerated.

Permissions distinguish **changing the instruction from doing the work**:
adding or removing a step, and setting recurrence, need creator-or-senior
standing, or an assignee could delete the part of the job they did not fancy,
or commit a colleague to a daily task forever. Reading adds the **creator**,
who must be able to see the photo of why their instruction could not be
carried out even after a reorganisation leaves them outranking nobody.

Schema: 3 tables, 4 Task columns, 6 indexes, 6 FKs — all additive,
`migrate diff` showed **0 DROP statements**. Applied to the throwaway test
database only.

Tests: run-task-extensions.ts **164/164**. npm test **1,219 assertions, 0
failures, exit 0**. Verified live over HTTP: an unrelated telecaller gets 404
on a valid attachment id, a supervisor gets 404 on another telecaller's file,
anonymous gets 401, and a telecaller's page contains neither the note nor the
filename from a task that is not theirs.

## merge(main): bring 21 commits of `main` onto this branch

This branch was cut from a base **21 commits behind `origin/main`** and never
rebased. `main` had meanwhile gained the loading-billing work, the sales
register, AVM vendor money, order-linked deliveries and "3-state statuses".
Merging conflicted in **23 files**.

How each side won, and why:

- **Dies** — both branches had the screen. `main` got it via `5306e06` with
  **no authorization on any of its four server actions**; this branch's port
  added the gates. Kept this branch's: the same model field-for-field, strictly
  more checks, and `main` never touched those files again.
- **Loading** — the reverse. `main` is far ahead (lintel slabs billed to the
  customer, deliveries booked against open orders, cash taken at the lorry),
  and this branch had accidentally reverted the lintel feature. Took `main`'s
  screens and server actions, then **re-applied this branch's
  `requireArea("loading")` gates**, which `main` still lacks entirely.
- **Dashboard** — kept this branch's per-role panel router over `main`'s
  598-line monolith, after checking panel by panel that it carries every
  section and every smart-alert rule `main` had, plus four more.
- **Tasks** — kept this branch's wholesale. `main`'s `not_done` status is the
  one feature the merge drops; recorded as an open question, and nothing
  hard-parses a status on read, so an existing row still renders.
- **Stock helpers** — `main`'s `lib/delivery-sync.ts` is byte-identical logic
  to what this branch had inlined in `clients/actions.ts`. Deleted the inline
  copies in favour of the shared module.
- **Nav** — `main`'s `/avm` route was absent from this branch and would have
  been lost; added, filed under Move. A duplicate `mason` entry and a
  duplicate `die` entry were dropped. `/clients/register` filed under Sell.
- **Schema** — resolved hunk by hunk, then verified mechanically: the merged
  schema is the exact **union of both sides' 68 models and 863 fields**, with
  one intended rename (`Vendor.payments` → `vendorPayments`).

### fix(order-status): one vocabulary, after the merge produced two

The merge's only real bug, and **a green test run did not see it.**

`Order.status` was `open | partial | complete` on this branch and
`upcoming | active | completed` on `main`, which had also changed the column
DEFAULT to `active`. Both sets of literals ended up in one codebase and all
1,219 assertions still passed, because every suite seeds its own vocabulary
and never meets the other's.

What the owner would have seen: the dashboard's **"Pending orders" panel
empty**, with no error anywhere — it queried `in: ["open", "partial"]`, which
a row defaulting to `active` never matches. Also a completed order counted as
open beside "Due from clients", the "Part delivered" pill never shown, and a
completed order's fulfilment stage no longer fixed.

`lib/order-status.ts` is now the single source: `OPEN_ORDER_STATUSES`,
`CLOSED_ORDER_STATUSES`, `isOrderOpen()`. Both lists carry the **legacy
spellings as well as the canonical ones** — the merge changes code, not rows,
and the historical orders are the ones most likely to be chased. Only
canonical values are ever written, and `OS-05` fails if that ever stops being
true. Legacy `complete` counts as closed on purpose: a finished order read as
open reappears in the queue as work somebody owes, which is the louder error.

Tests: `run-order-status.ts` **35/35**, wired into `npm run test:unit`.
`npm test` **1,254 assertions, 0 failures, exit 0**. Merged schema pushes
cleanly to a throwaway database. `probe-routes.mjs`: **all 60 routes 200** as
the owner, including the two `main` added.

## 2026-12-14 — WhatsApp video upload progress bar

- WhatsApp → Videos shows an upload progress bar ("Uploading… N%", then "Saving…"). A 14 MB video on a slow connection previously showed only "Uploading…" with no sign of progress.
- Live CRM setup (data, not code): "Quotation videos" flow created — trigger "Quotation sent on WhatsApp", 3 × `quotation_video` steps at 15 h / +33 h / +48 h with 15-hours.mp4, 48hr.mp4, 96hrs.mp4; active.

## 2026-12-14 — "Mark as sent" starts the video flow; WASI incoming format

- `markQuotationSent` with channel WhatsApp now starts the "quotation sent" flows, like Send on WhatsApp. Staff who send by hand (Open WhatsApp chat → Mark as sent) previously got no follow-up videos. Printed/email/other don't start them.
- Incoming-message parser reads WASI's `sent_at`, and its comment now documents WASI's real envelope.
- Upload progress bar is a styled div in the CRM red; Chrome drew `<progress>` green whatever the accent colour.
