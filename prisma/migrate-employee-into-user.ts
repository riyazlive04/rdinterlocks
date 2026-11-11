/**
 * Merge the `Employee` table into `User`. Dry-runs by default.
 *
 *   npx tsx prisma/migrate-employee-into-user.ts            # report only
 *   npx tsx prisma/migrate-employee-into-user.ts --apply    # do it
 *
 * ─── Why this exists instead of `prisma db push` ──────────────────────
 * `migrate diff` for this schema change emits:
 *
 *   ALTER TABLE "Advance" DROP COLUMN "employeeId", ADD COLUMN "userId" TEXT;
 *   ... the same for 5 more tables ...
 *   DROP TABLE "Employee";
 *
 * DROP COLUMN, not RENAME. Running that loses the link between every
 * attendance row, payout, advance, leave and loading-work and the person it
 * belongs to — and then drops the people as well. The screens would come back
 * up looking fine and empty, which is the worst failure mode available.
 *
 * So the rename is done by hand (RENAME COLUMN keeps the data), the Employee
 * rows are carried into User first, and the FK swap happens afterwards. One
 * transaction: either the whole merge lands or nothing does.
 *
 * ─── How a person is matched ──────────────────────────────────────────
 * On name, case-insensitively and trimmed, because that is already what
 * `verifyLogin` treats as one login (see assertNameAvailable in
 * settings/actions.ts). An Employee matching an existing User IS that person:
 * their payroll is copied onto the User row and their child records are
 * repointed. An Employee matching nobody becomes a NEW User, reusing the
 * Employee's own id so the child rows need no repointing at all.
 *
 * Ambiguity aborts rather than guessing — two Employees called "Raj" cannot be
 * resolved from here, and picking one would silently file one man's salary
 * under another.
 *
 * ─── The logins it creates ────────────────────────────────────────────
 * An imported Employee gets `role: "staff"`, no granted areas, and a pinHash
 * of 32 random bytes that is never printed — so the account EXISTS (it keeps
 * their payroll visible on /employees, which filters on active) but cannot be
 * signed into until an owner sets a password in Settings -> Team.
 */

import { PrismaClient } from "@prisma/client";
import bcrypt from "bcryptjs";
import crypto from "node:crypto";
import { writeFileSync } from "node:fs";

/**
 * Connects through DIRECT_URL, not DATABASE_URL.
 *
 * `DATABASE_URL` is the Supabase transaction pooler (port 6543,
 * `pgbouncer=true`). Transaction-mode pooling does not hold a session across
 * statements, which is exactly what a multi-statement DDL transaction needs —
 * the ALTER/RENAME batch below would fail or, worse, land partially. Prisma's
 * own `migrate`/`db push` use `directUrl` for the same reason, so this follows
 * them.
 */
const url = process.env.DIRECT_URL ?? process.env.DATABASE_URL;
if (!url) {
  console.error("Neither DIRECT_URL nor DATABASE_URL is set.");
  process.exit(2);
}
const prisma = new PrismaClient({ datasources: { db: { url } } });
const APPLY = process.argv.includes("--apply");

console.log(`Database: ${url.replace(/:[^:@/]*@/, ":***@")}\n`);

const norm = (s: string) => s.trim().toLowerCase();

type EmployeeRow = {
  id: string;
  name: string;
  role: string;
  payType: string;
  payRate: number;
  payFrequency: string;
  phone: string | null;
  joinedAt: Date;
  active: boolean;
};

/** The six tables that pointed at Employee, and whether the column is nullable. */
const CHILD_TABLES = [
  { table: "EmployeeAttendance", nullable: false },
  { table: "EmployeePayout", nullable: false },
  { table: "Advance", nullable: true },
  { table: "Leave", nullable: true },
  { table: "WorkerPayout", nullable: true },
  { table: "LoadingWork", nullable: true },
] as const;

async function columnExists(table: string, column: string): Promise<boolean> {
  const rows = await prisma.$queryRaw<Array<{ n: bigint }>>`
    SELECT count(*) AS n FROM information_schema.columns
    WHERE table_name = ${table} AND column_name = ${column}
  `;
  return Number(rows[0]?.n ?? 0) > 0;
}

async function tableExists(table: string): Promise<boolean> {
  const rows = await prisma.$queryRaw<Array<{ n: bigint }>>`
    SELECT count(*) AS n FROM information_schema.tables
    WHERE table_name = ${table}
  `;
  return Number(rows[0]?.n ?? 0) > 0;
}

async function main() {
  if (!(await tableExists("Employee"))) {
    console.log("No `Employee` table — this database is already merged. Nothing to do.");
    return;
  }

  const employees = await prisma.$queryRaw<EmployeeRow[]>`
    SELECT id, name, role, "payType", "payRate", "payFrequency", phone, "joinedAt", active
    FROM "Employee" ORDER BY name
  `;
  const users = await prisma.user.findMany({ select: { id: true, name: true } });

  // ─── Refuse on anything ambiguous, before touching a row ────────────
  const problems: string[] = [];

  const byEmpName = new Map<string, EmployeeRow[]>();
  for (const e of employees) {
    const k = norm(e.name);
    byEmpName.set(k, [...(byEmpName.get(k) ?? []), e]);
  }
  for (const [k, list] of byEmpName) {
    if (list.length > 1) {
      problems.push(
        `${list.length} employees are called "${list[0].name}" (${list
          .map((e) => e.id)
          .join(", ")}). Rename them apart first — they cannot be told from each other here.`
      );
      void k;
    }
  }

  const byUserName = new Map<string, typeof users>();
  for (const u of users) {
    const k = norm(u.name);
    byUserName.set(k, [...(byUserName.get(k) ?? []), u]);
  }
  for (const [, list] of byUserName) {
    if (list.length > 1 && byEmpName.has(norm(list[0].name))) {
      problems.push(
        `${list.length} users are called "${list[0].name}" and an employee matches that name. ` +
          `Resolve the duplicate logins first.`
      );
    }
  }

  const userIds = new Set(users.map((u) => u.id));
  for (const e of employees) {
    if (userIds.has(e.id)) {
      problems.push(`Employee ${e.id} ("${e.name}") shares an id with an existing user row.`);
    }
  }

  if (problems.length > 0) {
    console.error("Refusing to migrate:\n");
    for (const p of problems) console.error(`  - ${p}`);
    process.exitCode = 1;
    return;
  }

  // ─── Plan ───────────────────────────────────────────────────────────
  const merges: Array<{ emp: EmployeeRow; userId: string }> = [];
  const creates: EmployeeRow[] = [];
  for (const e of employees) {
    const match = byUserName.get(norm(e.name))?.[0];
    if (match) merges.push({ emp: e, userId: match.id });
    else creates.push(e);
  }

  const childCounts: Record<string, number> = {};
  const employeeIdColumnStillThere = await columnExists("Advance", "employeeId");
  if (employeeIdColumnStillThere) {
    for (const { table } of CHILD_TABLES) {
      const rows = await prisma.$queryRawUnsafe<Array<{ n: bigint }>>(
        `SELECT count(*) AS n FROM "${table}" WHERE "employeeId" IS NOT NULL`
      );
      childCounts[table] = Number(rows[0]?.n ?? 0);
    }
  }

  // Printed so whoever runs this can check the name matching themselves —
  // it is the one judgement the script makes on its own.
  console.log(`Existing logins (${users.length}):`);
  for (const u of users) console.log(`  "${u.name}"`);
  console.log();

  console.log(`Employees: ${employees.length}`);
  console.log(`  merged into an existing login: ${merges.length}`);
  for (const m of merges) console.log(`    "${m.emp.name}" -> user ${m.userId}`);
  console.log(`  imported as a new login (no password set): ${creates.length}`);
  for (const c of creates) console.log(`    "${c.name}" (${c.role}, ₹${c.payRate} ${c.payType})`);
  console.log(`\nChild rows to carry over:`);
  for (const { table } of CHILD_TABLES) console.log(`  ${table}: ${childCounts[table] ?? 0}`);

  if (!APPLY) {
    console.log("\nDry run — nothing written. Re-run with --apply to perform the merge.");
    return;
  }

  // The last step drops the table, so write the rows out first. Cheap, and the
  // only copy of these six people that survives a mistake in step 6.
  const backup = `prisma/pending/employee-backup-${new Date().toISOString().slice(0, 10)}.json`;
  writeFileSync(backup, JSON.stringify(employees, null, 2));
  console.log(`\nBacked up ${employees.length} employee row(s) -> ${backup}`);

  // ─── Apply ──────────────────────────────────────────────────────────
  // One transaction. The DDL is here rather than in `db push` because push
  // would DROP the columns; RENAME COLUMN keeps what is in them.
  await prisma.$transaction(
    async (tx) => {
      const run = (sql: string) => tx.$executeRawUnsafe(sql);

      // 1. Payroll columns on User. IF NOT EXISTS so a half-finished run is
      //    safe to repeat.
      await run(`
        ALTER TABLE "User"
          ADD COLUMN IF NOT EXISTS "jobTitle" TEXT,
          ADD COLUMN IF NOT EXISTS "payType" TEXT NOT NULL DEFAULT 'monthly',
          ADD COLUMN IF NOT EXISTS "payRate" DOUBLE PRECISION NOT NULL DEFAULT 0,
          ADD COLUMN IF NOT EXISTS "payFrequency" TEXT NOT NULL DEFAULT 'monthly',
          ADD COLUMN IF NOT EXISTS "phone" TEXT,
          ADD COLUMN IF NOT EXISTS "joinedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
      `);

      // 2a. Copy payroll onto the logins these people already had.
      for (const { emp, userId } of merges) {
        await tx.$executeRaw`
          UPDATE "User" SET
            "jobTitle" = ${emp.role},
            "payType" = ${emp.payType},
            "payRate" = ${emp.payRate},
            "payFrequency" = ${emp.payFrequency},
            phone = COALESCE(${emp.phone}, phone),
            "joinedAt" = ${emp.joinedAt}
          WHERE id = ${userId}
        `;
      }

      // 2b. Import the rest as new logins, REUSING the Employee id so every
      //     child row already points at the right user once renamed.
      for (const emp of creates) {
        const unusable = await bcrypt.hash(crypto.randomBytes(32).toString("hex"), 10);
        await tx.$executeRaw`
          INSERT INTO "User"
            (id, name, "pinHash", role, active, permissions, "createdAt",
             "jobTitle", "payType", "payRate", "payFrequency", phone, "joinedAt")
          VALUES
            (${emp.id}, ${emp.name}, ${unusable}, 'staff', ${emp.active}, '{}',
             ${emp.joinedAt}, ${emp.role}, ${emp.payType}, ${emp.payRate},
             ${emp.payFrequency}, ${emp.phone}, ${emp.joinedAt})
        `;
      }

      // 3. Drop the old FKs and the old unique index, then RENAME the columns.
      //    Renaming is the whole point: the values survive.
      for (const { table } of CHILD_TABLES) {
        await run(`ALTER TABLE "${table}" DROP CONSTRAINT IF EXISTS "${table}_employeeId_fkey"`);
      }
      await run(`DROP INDEX IF EXISTS "EmployeeAttendance_date_employeeId_key"`);
      for (const { table } of CHILD_TABLES) {
        await run(`
          DO $$ BEGIN
            IF EXISTS (SELECT 1 FROM information_schema.columns
                       WHERE table_name = '${table}' AND column_name = 'employeeId') THEN
              ALTER TABLE "${table}" RENAME COLUMN "employeeId" TO "userId";
            END IF;
          END $$
        `);
      }

      // 4. Repoint the children of everyone who was merged into an existing
      //    login. The ones imported in 2b need nothing — same id.
      for (const { emp, userId } of merges) {
        for (const { table } of CHILD_TABLES) {
          await tx.$executeRawUnsafe(
            `UPDATE "${table}" SET "userId" = $1 WHERE "userId" = $2`,
            userId,
            emp.id
          );
        }
      }

      // 5. Nothing may be left pointing at an id that is not a user.
      for (const { table } of CHILD_TABLES) {
        const orphans = await tx.$queryRawUnsafe<Array<{ n: bigint }>>(
          `SELECT count(*) AS n FROM "${table}" c
           WHERE c."userId" IS NOT NULL
             AND NOT EXISTS (SELECT 1 FROM "User" u WHERE u.id = c."userId")`
        );
        const n = Number(orphans[0]?.n ?? 0);
        if (n > 0) throw new Error(`${table} still has ${n} row(s) pointing at no user — rolled back.`);
      }

      // 6. New constraints, then the table goes.
      await run(
        `CREATE UNIQUE INDEX IF NOT EXISTS "EmployeeAttendance_date_userId_key"
           ON "EmployeeAttendance"(date, "userId")`
      );
      for (const { table, nullable } of CHILD_TABLES) {
        if (!nullable) {
          await run(`ALTER TABLE "${table}" ALTER COLUMN "userId" SET NOT NULL`);
        }
        await run(`
          ALTER TABLE "${table}"
            ADD CONSTRAINT "${table}_userId_fkey"
            FOREIGN KEY ("userId") REFERENCES "User"(id)
            ON DELETE ${nullable ? "SET NULL" : "RESTRICT"} ON UPDATE CASCADE
        `);
      }
      await run(`DROP TABLE "Employee"`);
    },
    { timeout: 120_000 }
  );

  const total = await prisma.user.count();
  console.log(`\n✓ Merged. ${total} user(s) now, payroll included.`);
  if (creates.length > 0) {
    console.log(
      `${creates.length} imported login(s) have NO usable password — set one in ` +
        `Settings -> Team before they can sign in.`
    );
  }
}

main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
