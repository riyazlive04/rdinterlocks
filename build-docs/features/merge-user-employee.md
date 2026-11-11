# Merge User + Employee

## Purpose

The app has two separate concepts — **User** (login, role, access) and **Employee** (payroll, attendance, leave) — with no link between them. In this factory every person who gets a salary also needs a login, so maintaining them in two places is confusing and error-prone. Merge them into one table and one management screen.

## What changes

### Schema (User table gains payroll fields)

Add to `User`:
- `jobTitle    String?` — freeform label ("driver", "watchman"), replaces `Employee.role`
- `payType     String   @default("monthly")` — monthly | daily | hourly
- `payRate     Float    @default(0)`
- `payFrequency String  @default("monthly")` — weekly | monthly
- `phone       String?`
- `joinedAt    DateTime @default(now())`

`User.role` stays as-is (access level). `jobTitle` is the display label.

### Schema (re-point relations)

Every FK that currently targets `Employee` must target `User` instead:
- `EmployeeAttendance.employeeId` → `EmployeeAttendance.userId`
- `EmployeePayout.employeeId` → `EmployeePayout.userId`
- `WorkerPayout.employeeId` → `WorkerPayout.userId`
- `Advance.employeeId` → `Advance.userId`
- `Leave.employeeId` → `Leave.userId`
- `LoadingWork.employeeId` → `LoadingWork.userId`

Then drop the `Employee` model.

### Data migration — `prisma/migrate-employee-into-user.ts`

**`prisma db push` must NEVER be run for this change.** `migrate diff` against
production emits `DROP COLUMN "employeeId"` on all six tables plus
`DROP TABLE "Employee"` — it drops rather than renames, so every attendance
row, payout, advance, leave and loading-work loses the person it belongs to,
and then the people are deleted too. The screens would come back up looking
fine and empty.

So the migration is hand-written and does the DDL itself, in one transaction:

1. `ADD COLUMN IF NOT EXISTS` the six payroll columns on `User`.
2. Each Employee is matched to a User **on name** (trimmed, case-insensitive —
   the same thing `verifyLogin`/`assertNameAvailable` already treat as one
   login). A match means it is the same person: copy their payroll across.
3. An Employee matching nobody becomes a **new User reusing the Employee's own
   id**, so its child rows need no repointing at all. It gets `role: "staff"`,
   no granted areas, and a bcrypt hash of 32 random bytes that is never
   printed — the account exists (keeping their payroll visible on `/employees`,
   which filters on `active`) but cannot be signed into until an owner sets a
   password.
4. `RENAME COLUMN "employeeId" TO "userId"` on all six tables — the values
   survive, which is the whole reason this is not `db push`.
5. Repoint only the children of people merged into an existing login.
6. Abort the transaction if any child row still points at a non-user.
7. Add the new FKs and unique index, then `DROP TABLE "Employee"`.

Anything ambiguous aborts before a row is touched: two Employees with the same
name, two Users with a name an Employee matches, or an id collision. Picking
one would file one person's salary under another.

Dry-runs by default (`npm run db:merge-employees`), applies with `--apply`.

**Dry run against production, 2026-11-10:** 2 existing logins ("Admin",
"Manager"), 6 employees (Dharshini/Accounts, Dhinakar/Manager,
Elaiyarani/Telecaller, Mubarak/Supervisor, Thavamani/Telecaller,
Vidhya/Telecaller), **0 merges, 0 child rows**. So the six real staff have
salaries and no logins, while the two logins are shared generic accounts —
which is the duplication this feature removes. Nothing to carry over, so the
migration is 6 inserts and a rename.

**Applied 2026-11-11.** `User` 2 → 8 rows, `Employee` dropped, `migrate diff`
now empty. The six imported logins hold `role: "staff"` (the owner's choice:
"all 'staff', you set roles after") and a password nobody can use. Before/after
snapshots and a JSON backup of the six Employee rows are in `prisma/pending/`.

### Settings UI

- **Deleted** `settings/employees/` entirely.
- `settings/users/` is now **"Team"**, with a "Pay & details" block (job title,
  phone, pay type, rate, frequency) below the access checkboxes. Each row shows
  the job title and rate, or "no salary set".
- The Settings hub drops the Employees entry and moves **Team** out of Factory
  into the **People** group, above Operators/Masons/Loaders.

### What `role` vs `jobTitle` means now

The one distinction the merge had to preserve:

| Field | Meaning | Example |
|---|---|---|
| `role` | access level — what screens they can open | `supervisor` |
| `jobTitle` | what they actually do, display only | `driver` |

A driver who logs in to mark attendance is `role: "staff"`,
`jobTitle: "driver"`. Nothing derives one from the other.

`personType` / `workerType` discriminators on Advance, Leave, WorkerPayout and
LoadingWork keep the value `"employee"`: operators, masons and loaders are
still their own tables, so the discriminator still has work to do. Only the
column moved.

### Employees pages (the operational screens)

- `/employees` — query `prisma.user` with payroll fields instead of `prisma.employee`
- `/employees/[id]` — same
- `/employees/actions.ts` — rewrite to use `User` model
- `/leave/page.tsx` — `employeeId` → `userId`
- `/payroll/page.tsx` and `/payroll/actions.ts` — same
- `/loading/` pages — `employeeId` → `userId`
- `/reports/page.tsx` — any employee references
- `lib/reports.ts` — any employee references

### Seeds

- `prisma/seed.ts` — remove Employee seeding, add payroll fields to User seeds
- `prisma/reset-data.ts` — remove Employee table reference

## Impact map

| File / area | Impact |
|---|---|
| `prisma/schema.prisma` | Add fields to User, re-point 6 FKs, drop Employee |
| `settings/employees/page.tsx` | Delete |
| `settings/users/page.tsx` + `manager.tsx` | Add payroll fields to form |
| `settings/actions.ts` | Remove employee CRUD, extend user CRUD with payroll |
| `employees/page.tsx` | Query User instead of Employee |
| `employees/[id]/page.tsx` | Query User instead of Employee |
| `employees/actions.ts` | All queries → User |
| `employees/[id]/advance-form.tsx` | employeeId → userId |
| `employees/[id]/payout-form.tsx` | employeeId → userId |
| `employees/[id]/attendance-controls.tsx` | employeeId → userId |
| `payroll/page.tsx` + `payroll/actions.ts` | employeeId → userId |
| `leave/page.tsx` + `leave/actions.ts` | employeeId → userId |
| `loading/page.tsx`, `loading/new/`, `loading/[id]/edit/` | employeeId → userId |
| `lib/reports.ts` | Employee → User |
| `prisma/seed.ts`, `prisma/reset-data.ts` | Remove Employee references |
| `settings/page.tsx` (hub) | Remove Employees link |
| `nav-config.ts` | No change needed (employees nav already points to `/employees`) |

## Edge cases

- **Employee with no matching User**: imported as a User keeping its own id,
  `active` copied from the Employee, with an unusable random password. Kept
  `active` deliberately — `/employees` filters on `active`, so importing them
  disabled would hide their payroll history on the one screen that shows it.
- **Name collisions**: Employee "Raj" and User "Raj" are the same person and
  are merged. Two Employees called "Raj", or two Users called "Raj" where an
  Employee matches, **abort the migration** — it cannot be resolved from the
  data and guessing files one person's salary under another.
- **Owner/Manager without payroll**: `payRate` defaults to 0 and reads as
  "no salary set" throughout, never as ₹0 owed.
- **Deleting a person who has pay history**: refused. `Advance.userId` and
  friends are nullable, so the database's own action is SetNull — deleting
  somebody with an unsettled advance would succeed and silently detach the
  money from whoever owes it. `deleteUser` now counts attendance, payouts,
  advances, leaves, worker payouts and loading works alongside tasks/shifts/
  leads, and tells the owner to deactivate instead.

## Acceptance criteria

1. Only one "Team" page in Settings — no separate Employees page. ✅
2. Creating a user includes payroll fields (optional). ✅
3. `/employees` shows **every** active user, not a paid subset — a filter on
   `payRate > 0` would reintroduce the two-class split this feature removes.
   An office login simply shows "no salary set". ✅
4. Attendance, leave, payroll, advances, payouts all work against User. ✅
5. No `prisma.employee` calls remain anywhere in the codebase. ✅
6. Existing production data is preserved via the migration script. ✅ applied
   2026-11-11; snapshot diff shows only the intended change, `migrate diff` is
   now empty.
7. The migration script is reviewed before running. ✅ (dry run above)

## Tests — `scripts/e2e/run-team-merge.ts`

| id | Asserts |
|---|---|
| TM-01 | a login and a salary are one row; `role` and `jobTitle` stay distinct |
| TM-02 | attendance is unique per (date, user); re-marking corrects, never duplicates |
| TM-03 | advance, leave and payout each join back to the person; `personType` unchanged |
| TM-04 | an office login with no salary is legal and defaults cleanly |
| TM-05 | no `Employee` table and no `employeeId` column survive anywhere |
| TM-06 | pay history must block a delete — proven by showing the DB itself would orphan it |
