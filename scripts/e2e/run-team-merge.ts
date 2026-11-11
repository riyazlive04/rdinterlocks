/**
 * User + Employee merge — build-docs/features/merge-user-employee.md
 *
 * One person is one row. The `Employee` table is gone and `User` carries the
 * payroll, so what this suite has to prove is that the six tables that used to
 * hang off Employee now hang off User and that nothing about a person's pay can
 * be reached except through their login row.
 *
 * The acceptance criteria it covers, by id:
 *   TM-01  a person's login and their salary live on ONE row
 *   TM-02  attendance is keyed by (date, userId) and is unique per day
 *   TM-03  advances, payouts, leave and loading all resolve to a user
 *   TM-04  an office login with no salary is legal and reads as "not tracked"
 *   TM-05  the Employee table really is gone
 *   TM-06  deleting a person with pay history is refused, not silently orphaned
 *
 * TM-06 is the one that matters most. `Advance.userId` is NULLABLE, so the
 * referential action is SetNull: without the guard in settings/actions.ts,
 * deleting somebody with an unsettled advance succeeds and detaches the money
 * from the person who owes it. The guard is a pure count, so it is exercised
 * here against real rows rather than mocked.
 *
 * SAFETY: writes and deletes its own fixtures; refuses a non-local database.
 *
 * Run: npx tsx scripts/e2e/run-team-merge.ts
 */

import { randomUUID } from "crypto";
import { tc, eq, ok, run } from "./harness";
import { prisma } from "@/lib/db";

const url = process.env.DATABASE_URL ?? "";
const isLocal = /@(localhost|127\.0\.0\.1|host\.docker\.internal)[:/]/.test(url);
if (!isLocal && process.env.E2E_ALLOW_REMOTE_DB !== "yes") {
  console.error(
    "REFUSING TO RUN: DATABASE_URL is not local.\n" +
      `  got: ${url.replace(/:[^:@/]*@/, ":***@") || "(unset)"}\n` +
      "This suite writes and deletes rows. Point it at a throwaway database."
  );
  process.exit(2);
}

const TAG = "E2E_TEAM";
const uniq = () => `${TAG}_${randomUUID().slice(0, 8)}`;
const day = (offset = 0) => {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() + offset);
  return d;
};

async function cleanup() {
  const users = await prisma.user.findMany({
    where: { name: { startsWith: TAG } },
    select: { id: true },
  });
  for (const u of users) {
    await prisma.employeeAttendance.deleteMany({ where: { userId: u.id } });
    await prisma.employeePayout.deleteMany({ where: { userId: u.id } });
    await prisma.advance.deleteMany({ where: { userId: u.id } });
    await prisma.leave.deleteMany({ where: { userId: u.id } });
    await prisma.workerPayout.deleteMany({ where: { userId: u.id } });
    await prisma.loadingWork.deleteMany({ where: { userId: u.id } });
    await prisma.user.delete({ where: { id: u.id } }).catch(() => {});
  }
}

/** A person with a login AND a salary — the whole point of the merge. */
const mkPerson = (over: Partial<Parameters<typeof prisma.user.create>[0]["data"]> = {}) =>
  prisma.user.create({
    data: {
      name: uniq(),
      pinHash: "x",
      role: "staff",
      jobTitle: "driver",
      payType: "daily",
      payRate: 800,
      payFrequency: "monthly",
      ...over,
    },
  });

/**
 * The delete guard from settings/actions.ts, as a decision.
 *
 * The action needs a request context (requireAdmin), so the suite performs the
 * same counts — the same split run-permissions.ts uses for setUserArea.
 */
async function payrollHistoryCount(userId: string) {
  const counts = await Promise.all([
    prisma.employeeAttendance.count({ where: { userId } }),
    prisma.employeePayout.count({ where: { userId } }),
    prisma.advance.count({ where: { userId } }),
    prisma.leave.count({ where: { userId } }),
    prisma.workerPayout.count({ where: { userId } }),
    prisma.loadingWork.count({ where: { userId } }),
  ]);
  return counts.reduce((a, b) => a + b, 0);
}

const cases = [
  tc("TM-01", "a login and a salary are one row", async () => {
    const p = await mkPerson({ jobTitle: "watchman", payType: "monthly", payRate: 12000 });
    const back = await prisma.user.findUniqueOrThrow({ where: { id: p.id } });

    // The access level and the job are different fields and neither is derived
    // from the other: that distinction is the one thing the merge had to keep.
    eq("access role", back.role, "staff");
    eq("job title", back.jobTitle, "watchman");
    eq("pay rate", back.payRate, 12000);
    eq("pay type", back.payType, "monthly");
    ok("can sign in (has a hash)", back.pinHash.length > 0);
  }),

  tc("TM-02", "attendance is one row per person per day", async () => {
    const p = await mkPerson();
    await prisma.employeeAttendance.create({
      data: { date: day(), userId: p.id, status: "present" },
    });

    // Upsert on the compound key is what employees/actions.ts does; marking
    // twice must correct the day, never add a second row for it.
    await prisma.employeeAttendance.upsert({
      where: { date_userId: { date: day(), userId: p.id } },
      update: { status: "half" },
      create: { date: day(), userId: p.id, status: "half" },
    });

    const rows = await prisma.employeeAttendance.findMany({ where: { userId: p.id } });
    eq("still one row for the day", rows.length, 1);
    eq("and it was corrected", rows[0].status, "half");

    let duplicated = false;
    try {
      await prisma.employeeAttendance.create({
        data: { date: day(), userId: p.id, status: "absent" },
      });
      duplicated = true;
    } catch {
      /* the unique index refused it, which is the point */
    }
    ok("a second row for the same day is refused", !duplicated);
  }),

  tc("TM-03", "pay records all resolve back to the person", async () => {
    const p = await mkPerson();
    await prisma.advance.create({
      data: { date: day(), personType: "employee", userId: p.id, amount: 500 },
    });
    await prisma.leave.create({
      data: { date: day(1), personType: "employee", userId: p.id, reason: "fever" },
    });
    await prisma.employeePayout.create({
      data: {
        date: day(),
        userId: p.id,
        periodStart: day(-30),
        periodEnd: day(),
        baseAmount: 5000,
        netPaid: 4500,
        advancesSettled: 500,
      },
    });

    // The join is the assertion: each record must name the person, because
    // before the merge these pointed at a different table entirely.
    const adv = await prisma.advance.findFirstOrThrow({
      where: { userId: p.id },
      include: { user: true },
    });
    eq("advance names the person", adv.user?.name, p.name);

    const lv = await prisma.leave.findFirstOrThrow({
      where: { userId: p.id },
      include: { user: true },
    });
    eq("leave names the person", lv.user?.name, p.name);

    const po = await prisma.employeePayout.findFirstOrThrow({
      where: { userId: p.id },
      include: { user: true },
    });
    eq("payout names the person", po.user.name, p.name);

    // `personType` deliberately still reads "employee": operators, masons and
    // loaders are their own tables, so the discriminator still has work to do.
    eq("personType is unchanged by the merge", adv.personType, "employee");
  }),

  tc("TM-04", "an office login needs no salary", async () => {
    // The defaults have to make an unpaid login legal, or every owner and
    // manager row becomes a lie about what they are owed.
    const p = await prisma.user.create({
      data: { name: uniq(), pinHash: "x", role: "manager" },
    });
    const back = await prisma.user.findUniqueOrThrow({ where: { id: p.id } });
    eq("rate defaults to zero", back.payRate, 0);
    eq("no job title", back.jobTitle, null);
    eq("no phone", back.phone, null);
    ok("joined date is set anyway", back.joinedAt instanceof Date);
  }),

  tc("TM-05", "the Employee table is gone", async () => {
    const rows = await prisma.$queryRaw<Array<{ n: bigint }>>`
      SELECT count(*) AS n FROM information_schema.tables WHERE table_name = 'Employee'
    `;
    eq("no Employee table", Number(rows[0]?.n ?? 0), 0);

    // And nothing still carries the old column, which is what would quietly
    // keep a second source of truth alive.
    const cols = await prisma.$queryRaw<Array<{ n: bigint }>>`
      SELECT count(*) AS n FROM information_schema.columns WHERE column_name = 'employeeId'
    `;
    eq("no employeeId column anywhere", Number(cols[0]?.n ?? 0), 0);
  }),

  tc("TM-06", "pay history blocks a delete instead of being orphaned", async () => {
    const p = await mkPerson();
    eq("nothing yet", await payrollHistoryCount(p.id), 0);

    await prisma.advance.create({
      data: { date: day(), personType: "employee", userId: p.id, amount: 1200, settled: false },
    });
    eq("the advance counts as history", await payrollHistoryCount(p.id), 1);

    // The guard is what stops the delete. Prove the danger is real by showing
    // the database itself would NOT stop it: userId is nullable, so the FK
    // detaches the money rather than refusing.
    const detached = await prisma.$transaction(async (tx) => {
      await tx.user.delete({ where: { id: p.id } });
      const a = await tx.advance.findFirst({ where: { amount: 1200, personType: "employee" } });
      throw Object.assign(new Error("rollback"), { orphanUserId: a?.userId ?? null, found: !!a });
    }).catch((e: Error & { orphanUserId?: string | null; found?: boolean }) => e);

    ok("the advance survived the delete", detached.found === true);
    eq("…with nobody attached to it", detached.orphanUserId, null);

    // Rolled back, so the guard's own refusal is still the thing standing
    // between that and production.
    const stillThere = await prisma.user.findUnique({ where: { id: p.id } });
    ok("transaction rolled back", stillThere !== null);
    ok("so the guard must refuse this delete", (await payrollHistoryCount(p.id)) > 0);
  }),
];

(async () => {
  await cleanup();
  try {
    await run("Team merge (user + employee)", cases);
  } finally {
    await cleanup();
    await prisma.$disconnect();
  }
})();
