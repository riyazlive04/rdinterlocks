# Project memory

Decisions made and why, constraints, conventions, open questions. Read at the
start of every session. Update whenever a decision is made.

## Constraints

- **The database is live production and takes writes during development.** A
  real Transcriber lead arrived mid-session on 2026-11-02. Treat every schema
  change as a production deploy.
- **`prisma db push` is the only migration path.** There is no migrations
  directory. Always run `prisma migrate diff --from-schema-datasource
  --to-schema-datamodel --script` first and read the SQL; a push that would
  `DROP` anything needs explicit confirmation.
- **Deployment target: Vercel** (owner, 2026-12-01; reverses the earlier
  "local now, VPS later"). Production is `https://rdinterlocks-cyan.vercel.app`,
  the project's stable production alias; never a per-deploy preview URL
  (Aura's popup and webhook target this exact origin). Open: Vercel Cron
  needs Pro for the `*/15` tick and calls with `CRON_SECRET`, not
  `CRON_API_KEY`; `/api/v1/cron/sweep` isn't in `vercel.json`; Vercel caps
  request bodies at 4.5MB (task attachments allow 5MB). Jobs stay HTTP
  endpoints, so an external scheduler can still drive them.
- **`DIRECT_URL` is the dangerous one.** The e2e suites all guard on
  `DATABASE_URL`, but `prisma db push` / `migrate` connect through
  `directUrl`, and `.env` points `DIRECT_URL` at live Supabase. Overriding
  `DATABASE_URL` alone passed every guard and would have pushed to
  production. `scripts/guard-local-db.mjs` now requires BOTH to be local and
  fronts `npm run test:seed`.
- **`prisma/seed.ts` wipes 34 tables.** It now refuses to run against a
  database holding data unless `--force-reset` is passed. For a live database
  use the targeted seeds instead; each dry-runs by default.

## Decisions

- **Auratel top-up wiring (2026-12-23).** Auratel's console is under `/admin` on `auratel.sirahdigital.in` (auratel.in is marketing only), so `AURA_PAYMENT_URL=https://auratel.sirahdigital.in/admin/owner/billing/rd-credit`. Auratel calls RD with the `auratel` entry of `INTEGRATION_API_KEYS` (key file `/root/rdi-auratel-api-key` on the RD VPS). Auratel prod needs `RD_EXTERNAL_BILLING_*`: ORG_ID `423dcf03-7af9-47bd-adfe-337a4ac97034` ("RD Interlock Brick"), BASE/REDIRECT `https://crm.rdbricks.in`, WEBHOOK_SECRET = RD's `AURA_PAYMENT_WEBHOOK_SECRET`, RATE 4300 (the live rate Auratel set 2026-12-03). Turning these on also turns on the quota gate: at zero balance RD's calls stop being transcribed. Payer must sign in to Auratel as an owner/manager of RD's workspace. The ledger still holds ₹140 of Nov SANDBOX top-ups.

- **Self-hosted on the client's Hostinger VPS (2026-12-02).** 200.141.5.181 → https://200-141-5-181.sslip.io. `/opt/rdi` holds three Docker containers on network `rdi`:
  - `rdi-db`: postgres:17, restored from a pg_dump of the Supabase `public` schema; not exposed.
  - `rdi-app`: the `Dockerfile` with Chromium, `CHROME_NO_SANDBOX=1`, env in `/opt/rdi/app.env`.
  - `rdi-caddy`: automatic HTTPS.

  The cron sweep and (since 2026-12-12) the WhatsApp tick run every 15 min from `/etc/cron.d/rdi`. The tick was enabled when the VPS had no flows or enrollments, so nothing overlaps with the Vercel/Supabase copy (whose own vercel.json cron still ticks Supabase). Once the VPS is the only live copy, retire Vercel/Supabase and point Auratel at the VPS URL.

| Decision | Why |
|---|---|
| Manager has the **same access** as Owner (`isAdmin` includes manager) | The factory runs with both seeing the same system; a manager who could not price a quotation could not cover for the owner. They remain distinct role strings because the task hierarchy must tell them apart. |
| Only an Owner may **confer owner rank** or edit an owner | Access and rank are different. The role field is the chain of command itself; a manager who could set it could promote themselves out of the hierarchy. Costs managers nothing else. |
| Telecaller rotation is **presence, not a call counter** | The original brief said "rotate every 15 calls". The owner corrected it: the number is not fixed (20, 30, whatever). What matters is seeing who is speaking, since when, and from where, so leads reach the right person. An open `DutySession` is what makes a telecaller routable. |
| **Manager approval of a payment creates the Order** | Accepting a quotation used to create one immediately, so work could reach the factory floor before anyone checked the money arrived. |
| `QuotationPayment` is **not** the money record | It is an unverified claim in a `pending` state. A cashbook reading it would count unverified and rejected claims as cash in hand. On approval it is copied into one authoritative `ClientPayment` + `CashEntry`. |
| Delivery zones are **never inferred** from free-text `place` | The bands' area lists genuinely overlap ("Ammapettai" and "Thoppur" each appear in two). A wrong guess is a ₹4–6/brick error on a priced document. `Lead.zoneId` is set explicitly by whoever established it on the call. |
| The quotation PDF is **frozen at submission** | The PDF route composes from current Settings, so a quotation approved in November re-rendered with January's terms. The reviewed bytes must be the sent bytes. |
| Locking begins at **`approved`**, not `sent` | Once a PDF is frozen and approved, editing the quotation underneath invalidates the approval. |
| `Die` / `DieUsage` kept, and given a screen | They existed in the live database but were never committed here, so the next push would have dropped them. Both empty. **Owner's ruling (2026-11-03): keep them and let the manager or supervisor maintain them.** Built as `/die`, ported from `origin/feature/register-dies-avm-tipper-pl` — whose four server actions had NO authorization at all; adding the gates was the work. |
| A costed die needs **cashbook** access, not just `die` | Registering and flipping a mould is a shop-floor fact. Recording what it COST writes a `CashEntry` + `Expense`, so a supervisor without `expense` saves it at zero and a manager adds the amount — which is the normal order anyway, since the die arrives before the invoice. |
| Deleting a die is **owner/manager only** | It removes the `Expense` *and* its `CashEntry`. Money leaving the books is not a shop-floor act — same reasoning as the payment-approval gate. |
| Navigation grouping **grants nothing** | Phase 6 is presentation only: `groupedNav` calls `visibleNav` and partitions the result, so access rules keep sole authority. NAV-01 asserts set equality for every role — if grouping dropped an item a role would silently lose a route, and on mobile `/menu` is the only path to it. |
| A supervisor's menu **keeps Clients & Sales** | The plan's acceptance said "only Make and Move". Wrong: `sales` is in `DEFAULT_AREAS_BY_ROLE.supervisor`, so hiding it would be an access change and would leave a page they can open with no link to it. |
| Settings keeps its **existing 9 groups** | The plan proposed re-dividing Settings three ways. It is already grouped and only owner/manager see it, so collapsing 9 labelled groups into 3 larger ones loses information for no gain. Not done; deliberate. |
| **One** definition of what a client owes (`lib/outstanding.ts`) | Three were live and disagreed: the clients list omitted add-ons, returns and advances; the detail page had the fuller formula; the owner dashboard summed only `take: 5` orders, so the headline receivables figure understated the total with nothing on screen to say so. |
| Receivables age **FIFO over orders** | There are no invoices, so an order is the billable unit, and money settles the oldest bill — which is what the office already does informally. Allocating each payment to the order named on it leaves advances unallocatable. The buckets always sum to the balance; that invariant is what makes the view checkable. |
| An overpayment reads as a **credit**, not zero | `Math.max(0, balance)` hid a genuine overpayment from the only people who could refund it. |
| Stock allocation is **derived, never stored** | Phase 8 was planned as a reservation table. Rejected: a stored reservation needs keeping in step with order creation, cancellation, partial dispatch, stage reversal and manual corrections — six writers to one derived number. Recomputing on read holds nothing and cannot drift, and "release on cancellation" and "partial dispatch" stop being rules anyone implements. |
| Allocation is **advisory, not a lock** | Two people dispatching in the same second can both pass. Accepted for one supervisor and one godown, with bricks physically counted onto the lorry and `remaining` reconcilable afterwards. Revisit if a second godown opens. |
| Server-action **decisions** live in pure functions | Next.js server actions cannot be driven over HTTP from a script (encrypted action ids, no request context), so the rules were lifted into `decideStageChange` and the `can*Task*` family and the actions now call them. The boundary did not move: roles are still read from the DB inside the action. |
| Password minimum **8 for full access**, 4 for the rest | A password is the only factor left since the bypass closed, and owner/manager can read the cashbook and payroll and mint logins. Floor-staff codes stay short on purpose. |
| Settings keeps **9 groups**, not 3 | See the navigation row above — already grouped, owner/manager only, so re-dividing loses information. |
| Access areas carry a **group**, the same five as the nav | 22 flat checkboxes in declaration order is the wall phase 6 removed from the sidebar, and the permission screen is the one place a mis-click hands somebody the payroll. PERM-01 asserts every area is in exactly one group — an ungrouped area would not render and would look identical to a revoked grant. |
| `setUserArea` is **one area at a time**, not a reuse of `updateUser` | `updateUser` takes name, role, permissions and active together, so driving one checkbox through it means the browser sends the whole user back: a stale tab could revert a rename or re-enable a disabled login. One-area writes also mean two owners toggling different areas cannot clobber each other. |
| Per-area grants are **not stored** for full-access roles | `isAdmin` short-circuits `can()`, so writing a grant for an owner or manager would be a lie the UI then has to explain. The matrix shows "everything" and points at the role instead. |
| Zone renames happen **in place** (`ZoneDef.renameFrom`) | The seeder upserts on `name`, so renaming a zone would create a second row and orphan the first — still holding its ZonePrices and still offered in the dropdown. Two plausible zones for one place is worse on a priced document than a stale name. RATE-07 asserts no rename target collides with a live name. |
| The rate chart is transcribed **twice** | Once as `prisma/delivery-zone-defs.ts`, once in `scripts/e2e/run-pricing.ts`, read off the PDF independently, and compared cell by cell. A mistyped digit fails nothing on its own — it quotes a plausible wrong price that is only found after the customer has the document. One copy proves nothing. |
| **Karnataka = customer's own transport** (assumption) | The 2026-11-03 sheet adds "Karnataka (Transport own)" at ₹44/₹54. Read as the customer arranging their own lorry, because ₹44/₹54 sits just under the 0-20 km band and far below 300 km+ (₹61/₹78) — only possible if no delivery is being paid for. **If it means RD sends its own vehicle, the row is wrong and the price is far too low.** Flagged to the owner, not silently assumed. |
| Task progress is `open | wip | done`, and `wip` is **reconciliation** | The live database still defaults `Task.status` to `"wip"`, a value predating the schema. The tasks page treated it as not-done and showed it; **all three dashboards filtered `status: "open"` exactly and hid it.** Making it first-class fixed that split. Every count now asks "not done", never "is open". |
| Task status has **no one-step rule**, unlike fulfilment stages | The stage rule exists because an order marked `dispatched` that was never made reads as sent and is only found when the customer rings. A task marked done that is not done is visible to whoever assigned it, so the ceremony would buy nothing and would block the common case of a five-minute job that never "starts". |
| **The assignee may change priority**, not just the delegator | They are usually the person who discovers something is urgent, and a senior can always correct it. Same permission as changing status (`canUpdateTaskStatus`). |
| Overdue outranks **urgent** in the task sort | A missed deadline is already a failure; an urgent task due next week is not yet one. |
| Recurrence is **completion-driven**, never clock-driven | Two reasons: this factory runs no scheduler, and — the one that matters — a clock-driven routine nobody completes stacks up. "Sweep the yard" unchecked for six weeks becomes forty-two rows and ruins the one screen meant to say what needs doing. One open occurrence at a time is correct, not a limitation. **Cost:** a missed week is not recorded as missed; read the completion history for that. |
| Attachments are **bytes in the row**, on an allow-list | Same decision as `QuotationDocument`: no object storage, no persistent disk, so a file on disk is what a redeploy loses. The type is an allow-list, never a block-list, because the file is served to a browser and HTML/SVG/XML can execute in this origin. Only images and PDF go inline; text and CSV are forced as downloads. |
| The attachment route returns **404, not 403** | For both "no such file" and "not yours", so responses cannot be used to enumerate which attachment ids exist. A cuid is unguessable but it is not a permission — the security review found that exact mistake twice. |
| **Creator** can always read a task back | The one way `canViewTask` is broader than `canUpdateTaskStatus`. Whoever asked for the work must see the photo of why it could not be done, even after a reorganisation leaves them outranking nobody. |
| Changing the **instruction** ≠ doing the work | Adding/removing a checklist step and setting recurrence need creator-or-senior standing; ticking a step needs only contributor. Otherwise an assignee could delete the part of the job they did not fancy, or commit a colleague to a daily task forever. |
| Nobody outranks an **owner**, including for reading | So an owner's task is readable only by its assignee or creator, not by another owner. The phase 4 no-peers rule applied consistently to reading. Pinned by VIS-03. |
| Base price matrix = the **0–20 km band** | The owner's rate chart prices by distance and has no factory-gate column. Stated as an assumption; change in Settings → Price matrix if collection differs. |
| **`Employee` merged into `User`** (2026-11-10) | **Owner's ruling:** "the employee and the users are some no difference hence combine both together." The production data proved it: 6 Employee rows were the real staff (Accounts, Manager, Supervisor, 3× Telecaller) with salaries and **no logins**, while the only 2 logins were shared generic accounts ("Admin", "Manager"). Two tables meant maintaining the same person twice with nothing joining them. I first proposed keeping them separate with a `userId` link and was overruled — correctly. |
| `role` is access, **`jobTitle`** is the job | The merge collided two fields both called `role`: `User.role` is the access level (owner/manager/supervisor/…), `Employee.role` was a free-text label ("driver", "watchman"). The label became `jobTitle`. A driver who logs in is `role: "staff"`, `jobTitle: "driver"`; nothing derives one from the other. |
| `/employees` lists **everyone**, not paid staff only | The plan said filter on `payRate > 0 \|\| jobTitle`. Rejected while building: that reintroduces the hidden two-class split the merge exists to remove. An office login shows "no salary set", which is honest and needs no rule. |
| `personType`/`workerType` keep the value **`"employee"`** | Operators, masons and loaders are still their own tables, so the discriminator still distinguishes something real. Only the FK column moved (`employeeId` → `userId`). Renaming the value would have churned four tables' data for nothing. |
| The Employee merge is **hand-written SQL, never `db push`** | `migrate diff` emits `DROP COLUMN "employeeId"` ×6 and `DROP TABLE "Employee"` — it drops where it should rename, so every attendance row, payout, advance, leave and loading-work would lose its person and then the people would be deleted. The screens would come back up looking fine and empty. `prisma/migrate-employee-into-user.ts` does `RENAME COLUMN` instead, in one transaction, and aborts on any ambiguous name match. |
| An imported employee's login is **active with an unusable password** | Not `active: false`: `/employees` filters on `active`, so importing them disabled would hide their payroll on the one screen that shows it. They get a bcrypt hash of 32 random bytes that is never printed, so the row exists and cannot be signed into until an owner sets a password. |
| **Auratel sets the transcription rate**, not RD's admin (2026-11-12) | **Owner's ruling:** "the transcription rate should be set from the auras side." Aura is the seller; letting the buyer's admin set the price they pay was a flaw (₹0.01/hr was possible). The `/credits` rate editor and `setRate` action are gone; Aura posts `POST /api/v1/transcription/rate`, HMAC-signed with `AURA_PAYMENT_WEBHOOK_SECRET` (the bearer alone must not move money), with a signed `at` that must be within 5 min of RD's clock and newer than the latest rate, so an old request can't be replayed to roll the price back. No schema change: `TranscriptionRate` already kept history. |
| **Transcription price is ₹39/hr** (3900 paise), up from the ₹35 sandbox value (2026-11-13) | Owner's decision. Aura pushes it via the signed rate endpoint; RD debits RD's balance at this price regardless of Aura's internal STT cost. Flagged: with speaker separation a 5-min call costs Aura ≈₹3.45 vs ₹3.25 earned. |
| **No RBI/payment-aggregator concern** for Aura collecting RD's top-ups (2026-11-13) | Owner: RD is Sirah's client and Sirah builds and runs both RD's app and Auratel, so this is RD paying its own vendor for a service. |
| **Top-up invoices are issued through Sirah OS** (2026-11-13) | Owner's decision. The integration issues none today. Owner will supply the Sirah OS prompt; until it ships, no live top-up should be taken without an invoice path. |
| `deleteUser` now counts **payroll history** too | `Advance.userId`, `Leave.userId`, `WorkerPayout.userId` and `LoadingWork.userId` are nullable, so the referential action is SetNull: deleting somebody with an unsettled advance would not fail, it would quietly detach the money from the person who owes it. TM-06 proves the danger by showing the database itself permits it. |

- **Server time zone is forced to IST** in `src/instrumentation.ts` (2026-12-02).
  All date boundaries use the local clock; Vercel is UTC and reserves `TZ`.
- **Ready stock = batch age > curingDays, or a return** (`readyBatchWhere`,
  2026-12-02). `StockBatch.stage` is not advanced by anything; don't read it.
- **New deployment on a second GitHub account shares the live Supabase DB**
  (owner, 2026-12-02). Both deployments' crons hit the same data; the tick's
  claim guard and the sweep's idempotency make that safe.

- **Quotation QR = the 2026 template's QR (dharansolars@okaxis)** unless a UPI
  ID is set in Settings (owner confirmed 2026-12-02). Quotation wording is fixed
  in `quote-pdf-template.ts`, copied word for word from the owner's template.

## Conventions

- Areas (`src/lib/access.ts`) answer "may this user open this screen".
  `src/lib/roles.ts` answers "where do they sit in the chain of command".
  Keep the two separate.
- Every authorization decision re-reads the subject's role from the database.
  Never trust a role or id that arrived with the request.
- New behaviour ships **off by default** behind a Settings flag, so the desk's
  current workflow is never changed by a deploy.
- Refusals name the reason and a route out ("500 ordered, 1000 minimum —
  raise the quantity, pick a nearer zone, or type an agreed price").

## Open questions
- **Quotation videos (2026-12-07):** configured in the CRM (WhatsApp → Videos, plus a sequence triggered "when a quotation is sent on WhatsApp"); the Meta template is generic so swapping videos needs no re-approval. Deployed to the VPS; tick cron on since 2026-12-12.
- **WhatsApp via WASI (2026-12-07):** client corrections applied: Tamil only, phone 8667038427, delivery 4–5 working days (also in the quotation PDF), ₹1,000 booking advance, quotation PDF sent only on staff "Send". 11 Tamil templates submitted to Meta via WASI, pending. Sender not yet switched to WASI. See features/whatsapp-templates.md. Quotation videos: 3 in total, at 15/48/96 h after the quotation (waiting on the files).

- **`main`'s `not_done` task status was dropped by the merge (2026-11-03).**
  `main` modelled a task as `wip | done | not_done`, where `not_done` is a
  closed state that must carry a reason. This branch models the same
  situation as a task that stays `open`/`wip` with a `statusReason`, and its
  status set is `open | wip | done`. Keeping this branch's tasks screen (far
  larger: priority, categories, steps, notes, files, recurrence) means
  `not_done` no longer exists anywhere in the code.
  - Nothing hard-parses a status on READ, so a production row still holding
    `not_done` renders as "not done" rather than crashing.
  - **Unverified:** whether any live row actually holds it. Production reads
    were blocked by the sandbox, so this was never checked. Query:
    `SELECT status, count(*) FROM "Task" GROUP BY status;`
  - Decide: re-add `not_done` as a fourth status, or leave it as
    "open with a reason".


- ~~**Above 160 km conflicts.**~~ **Resolved by the 2026-11-03 sheet**, which
  lists both rows explicitly as separate bands: *above (160-300)* at ₹58/₹73
  and *300 kms & above* at ₹61/₹78. It was never a conflict — both were right.
  The 160-300 band also turned out to contain **Dindigul**, which had been
  transcribed into 110-160 (₹3-6/brick under-quote on every Dindigul job).
- **`masonRate` is 0** on all four price rows — the rate chart is sell-side
  only, and **the 2026-11-03 sheet still is**, so this is not something a new
  chart will fix. Mason payouts compute as zero until filled in. **Now visible
  rather than silent:** Settings → Price matrix counts the gaps, names the
  combinations and says what each one breaks. Still needs the figures from the
  owner.
- **Godown is unpriced.** It is a ConstructionType but absent from the chart —
  **still absent from the 2026-11-03 sheet**, which has only C (Compound) and
  R (Room) columns. Quoting it is refused, with a message naming the fix
  (TC-DBQ-03). Needs a Godown rate from the owner, or the type retiring.
- **Call recordings** are deferred. The Transcriber sends only a `callId`; the
  cheapest fix is a `recordingUrl` sent alongside the lead, which needs a
  change on the provider's side and so has a lead time.
- ~~**Lead intake direction.**~~ **Resolved 2026-11-03: the provider PUSHES to
  us**, on channel `metarelay`. Configured in `.env`
  (`LEAD_WEBHOOK_CHANNELS`), verified end to end against the local server: a
  signed delivery returns 201 and creates the lead; a forged signature, a
  missing signature and an unknown channel all return 401. **The secret lives
  only in `.env`, which is gitignored — it is not in any commit.**
  `lib/facebook-feed.ts` (the pull relay) is therefore not needed for this.
  **Open:** the endpoint given is
  `https://sirah-crm-tfvi.vercel.app/api/v1/leads/webhook/metarelay` — a
  **Vercel** URL whose path is this app's own route, which contradicts the
  recorded "not Vercel" deployment decision. Either this app is deployed
  there after all, or `sirah-crm` is a separate relay that forwards to it.
  Needs confirming before the channel is treated as live.
- ~~**Password minimum is 4.**~~ **Resolved:** 8 for owner/admin/manager, 4
  kept for supervisor/telecaller/staff (a short code tapped into a tablet by
  the machine is not the account worth hardening, and raising it pushes the
  code onto a wall). `minPasswordLength` / `passwordProblem` in `lib/roles.ts`
  drive both the form and the server action. **Login is unchanged**, so
  existing short passwords keep working — the rule bites on the next change.
  **Owner's ruling (2026-11-03): no forced reset — the requirement will be
  shown to the manager as a popup when the system moves to production.** That
  popup is NOT built: it needs a "we are live now" signal that does not exist
  yet.

## Known issues

- 17 ESLint warnings, all pre-existing unused imports. 0 errors.
- ~~**The Employee→User merge is not applied to production.**~~ **APPLIED
  2026-11-11** on the owner's instruction. 6 employees became logins (all
  `role: "staff"` — the owner's choice — with unusable passwords), `User` went
  2 → 8 rows, and `migrate diff` is now an empty migration, so the live schema
  matches the code. Before/after snapshots and the 6-row backup are in
  `prisma/pending/`. **The six imported logins still have no usable password**
  — set one in Settings → Team before any of them can sign in, and give them
  real roles (Dhinakar is the Manager, Mubarak the Supervisor, three are
  Telecallers) since they all landed on `staff`.
- **`scripts/e2e/run-team-merge.ts` has never been run.** It refuses a
  non-local database (it writes and deletes rows), and no throwaway database
  was reachable: Docker Desktop's daemon would not come up, and the native
  PostgreSQL 18 on `localhost:5432` needs a password that was not supplied.
  TM-06 — the only cover for the `deleteUser` payroll guard — is therefore
  unverified. Run it before trusting that guard.
- **The live schema push is PREPARED AND REVIEWED but NOT APPLIED.** The
  exact SQL is committed at
  `prisma/pending/2026-11-03-task-extensions-and-stock-flag.sql`: entirely
  additive, 0 DROP/TRUNCATE/DELETE. A before-snapshot of the live database
  was taken (`scripts/db-snapshot.ts`) — 65 tables, 590 columns, 864 leads,
  121 cash entries, 46 client payments. `npx prisma db push` was **blocked by
  the sandbox's production-deploy guard**, not by a problem with the change.
  It needs the user to run it or to grant the permission.
- **Production zones are still the OLD rate chart.** The 2026-11-03 seed is
  idempotent and non-destructive: 6 updates, 2 renames, 1 new Karnataka band.
  Until it runs, Dindigul quotes at the 110-160 km rate (₹3-6/brick under).
- **The task extension schema is on the throwaway test database only** —
  `TaskChecklistItem`, `TaskComment`, `TaskAttachment`, plus `Task.category`,
  `recurrence`, `recurrenceSpawnedAt`, `recurrenceParentId`. All additive
  (`migrate diff`: 0 DROP statements). `/tasks` will error on production
  until pushed.
- **`Task.priority` and `Task.startedAt` are on the throwaway test database
  only** (two additive columns + one index; `migrate diff` showed no `DROP`).
  Production lacks them, so `/tasks` will error there until pushed.
- **The 2026-11-03 rate chart has been applied to the throwaway test database
  only.** Production still has the old zones, so Dindigul still quotes at the
  110-160 km rate there and Karnataka is unquotable. Run
  `npx tsx prisma/seed-delivery-zones.ts` (dry run first — it prints the two
  renames and the one new band) when the owner says to go live.
- `Settings.stockAllocationEnforced` has been pushed to the **throwaway test
  database only**. Production still lacks the column, so the automation page
  will error there until it is pushed. One additive `ADD COLUMN`, no `DROP`
  (`migrate diff` checked). **Owner's instruction (2026-11-03): do not move to
  production for now** — so it stays unpushed and the app is local-only until
  they say otherwise.
- **The production-time manager popup for the new password minimum is not
  built.** Decided, not implemented: there is no signal for "we are in
  production now". It needs a trigger (a Settings flag, or first run against
  the live database) before it can exist.
- The branch is **pushed to GitHub** (`origin/feat/lead-intake-quote-review`)
  and `main` has been fast-forwarded onto it. See "Merging main" below.
- ~~`changePassword` changed the wrong user's password.~~ **Fixed:** it
  loaded `findFirst({ role: "admin" })`, so a manager changing "their"
  password edited the owner's row (not an escalation — they still needed the
  owner's current password — but their own password never changed and nothing
  said so), and it threw "No admin user found" outright if the sole owner's
  role string was `owner`. Now operates on the session user, re-read from the
  database.

## Merging `main` into this branch (2026-11-03)

This branch was cut from a base 21 commits behind `origin/main` and never
rebased, so `main` meanwhile gained the loading-billing work, the sales
register, AVM vendor money and "3-state statuses". Merging conflicted in 23
files. The decisions worth keeping:

- **`Order.status` had TWO vocabularies.** This branch used
  `open | partial | complete | cancelled`; `main` used
  `upcoming | active | completed | cancelled` and changed the column DEFAULT
  to `active`. Both sets of literals ended up in one codebase and **every
  test still passed**, because each suite seeded its own vocabulary and never
  met the other's. The live failure was silent: the owner's "Pending orders"
  panel queried `in: ["open", "partial"]`, which matches nothing once a row
  defaults to `active`, so it rendered empty with no error.
  **Resolved** by making `lib/order-status.ts` the single source:
  `OPEN_ORDER_STATUSES` / `CLOSED_ORDER_STATUSES` / `isOrderOpen()`, each
  carrying the LEGACY spellings as well as the canonical ones, because rows
  written before the merge are still in the database and the merge does not
  rewrite them. Only canonical values are ever written (`deriveOrderStatus`).
  Legacy `complete` counts as CLOSED, deliberately: a finished order wrongly
  read as open reappears in the fulfilment queue and the pending panel, which
  is the louder error. Covered by `scripts/e2e/run-order-status.ts` (35
  assertions).
- **Dies existed on both sides.** `main` added the same screen via `5306e06`
  with **no authorization on any of its four server actions**; this branch's
  port added the gates. Kept this branch's version — field-for-field the same
  model, strictly more checks. `main` never touched those files again.
- **Loading went the other way.** `main` is far ahead there (lintel slabs,
  order-linked deliveries, pay-at-the-lorry), and this branch had
  accidentally reverted the lintel feature. Took `main`'s loading screens and
  server actions, then **re-applied this branch's `requireArea("loading")`
  gates**, which `main` still lacks entirely.
- **Tasks**: kept this branch's version wholesale. `main`'s `not_done` status
  is **the one feature dropped by the merge** — see Open questions.
- `lib/delivery-sync.ts` (from `main`) is byte-identical logic to the stock
  helpers this branch had inlined in `clients/actions.ts`; the inline copies
  were deleted in favour of the shared module.
- `Vendor.payments` was renamed `vendorPayments` by this branch. No code
  reads that relation field by name, and typecheck is clean.

### Consequence to be aware of

`isAdmin()` on this branch includes `manager`; on `main` it did not. The
merge keeps this branch's rule, so **a manager now has full access to
`main`'s newer screens too** (sales register, loading money, AVM). That
follows the role decision already recorded above, but it had never applied
to those screens before.

- **Automation flows + chatbot (2026-12-12):** staff build flows in WhatsApp → Automation flows.
  - Triggers: stage, quotation sent/accepted, payment approved, delivery done. Fields are mapped per placeholder, with a preview.
  - Chatbot rules answer incoming messages through the signed WASI webhook.
  - Decisions: after-sale flows ignore won/lost; flow actions return `{error}` (production hides thrown messages); unknown WhatsApp numbers create no lead (open question for the client); auto-replies skip quiet hours and the daily cap but repeat a rule at most once per 12 h per lead.
  - Deployed to the VPS, backup `/opt/rdi/backup-2026-12-12-pre-wa-flows.dump`.
  - Chatbot needs `WASI_WEBHOOK_SECRET` plus WASI webhook setup. See features/whatsapp-automation-flows.md.

- **Mark as sent starts flows (2026-12-14):** "Mark as sent" with WhatsApp chosen fires `quote_sent`, because staff send by hand and the videos must still follow. Printed/email/other don't (the flow follows up on WhatsApp). Decided by the client's request to fix the gap.
- **WASI incoming webhook (2026-12-14):** WASI generates the signing secret when the forwarding URL is saved in its admin panel; the CRM can't choose it. It isn't shown in WASI's admin UI, only in the save response.

- **Supabase copy is gone (found 2026-12-23).** The Supabase pooler answers "tenant/user postgres.luqdkkxqdaxixtvravwi not found", so the Vercel deploy has no database. The VPS (crm.rdbricks.in) is the only live copy; schema changes go there only. Retire the Vercel project.

- **Auratel lead gap (2026-12-29).** Auratel sent no call leads from 2026-11-03: transcription was switched off for RD on Auratel, and that path skipped the CRM send; its link also still pointed at the dead Vercel copy. Fixed on Auratel (92ea6ba8, deployed) and the link repointed to crm.rdbricks.in. Backfill: answered calls only, Oct 1 onward, oldest first, throttled under the 60/min import limit. Missed/unanswered calls are not sent (user's call: left out). Backfilled leads keep their call date (features/lead-backfill-dates.md).
- **Lead identity is the phone (2026-12-29).** contactKey stays the first match, then the last 10 digits of phoneNumber. Converted leads are not matched by phone: a client's new enquiry is a new lead. Open: `whatsapp-receive.ts` still matches replies on contactKey only, so a STOP or reply from an Auratel lead (hash key) is not linked to it.
