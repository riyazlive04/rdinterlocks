/**
 * Stock batch fixes (audit 2026-12-02): numeric batch codes, one "ready"
 * rule for every screen, and atomic stock writes under concurrent deliveries.
 *
 * SAFETY: writes and deletes its own fixtures. Refuses to run unless
 * DATABASE_URL is local — see the header of run-db.ts for the setup.
 *
 * Run: npx tsx scripts/e2e/run-stock.ts
 */
import { randomUUID } from "crypto";
import { tc, eq, ok, run } from "./harness";
import { prisma } from "@/lib/db";
import { applyStockDeltas, nextBatchCode, readyBatchWhere } from "@/lib/delivery-sync";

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

const TAG = "E2E_STOCK";
const DAY = 86400000;
const created: string[] = [];
let sizeId = "";

async function batch(code: string, remaining: number, producedAt: Date, source = "production") {
  const b = await prisma.stockBatch.create({
    data: { code, brickSizeId: sizeId, count: remaining, remaining, producedAt, source },
  });
  created.push(b.id);
  return b;
}

async function cleanup() {
  await prisma.stockBatch.deleteMany({ where: { id: { in: created } } });
  await prisma.stockBatch.deleteMany({ where: { code: { startsWith: TAG } } });
  await prisma.brickSize.deleteMany({ where: { label: { startsWith: TAG } } });
}

const cases = [
  tc("STK-01", "Batch codes count numerically past B-999 (text sort repeated B-1000)", async () => {
    // Far above any real code, so the max is ours: text sort ranks B-99999 above B-100000.
    await batch("B-99999", 0, new Date());
    await batch("B-100000", 0, new Date());
    eq("next production code", await nextBatchCode("B"), "B-100001");
    await batch("R-99999", 0, new Date(), "return");
    await batch("R-100000", 0, new Date(), "return");
    eq("next return code", await nextBatchCode("R"), "R-100001");
  }),

  tc("STK-02", "Ready = age over curingDays, or a return; never the stored stage column", async () => {
    const curing = (await prisma.settings.findUnique({ where: { id: "default" } }))?.curingDays ?? 10;
    const cured = await batch(`${TAG}-cured`, 100, new Date(Date.now() - (curing + 2) * DAY));
    const fresh = await batch(`${TAG}-fresh`, 100, new Date(Date.now() - 1 * DAY));
    const ret = await batch(`${TAG}-ret`, 100, new Date(), "return");
    const ready = await prisma.stockBatch.findMany({
      where: { brickSizeId: sizeId, code: { startsWith: TAG }, ...(await readyBatchWhere()) },
      select: { id: true },
    });
    const ids = new Set(ready.map((r) => r.id));
    ok("a cured production batch is ready", ids.has(cured.id));
    ok("a 1-day-old batch is not", !ids.has(fresh.id));
    ok("returned bricks are ready at once", ids.has(ret.id));
  }),

  tc("STK-03", "Two deliveries at the same moment both come off stock (no lost update)", async () => {
    await prisma.stockBatch.deleteMany({ where: { brickSizeId: sizeId } });
    await batch(`${TAG}-pool`, 3000, new Date(Date.now() - 60 * DAY));
    await Promise.all([
      applyStockDeltas(new Map([[sizeId, -1000]])),
      applyStockDeltas(new Map([[sizeId, -500]])),
    ]);
    const left = await prisma.stockBatch.aggregate({ where: { brickSizeId: sizeId }, _sum: { remaining: true } });
    eq("3000 - 1000 - 500", left._sum.remaining, 1500);
  }),
];

(async () => {
  await cleanup();
  const s = await prisma.brickSize.create({ data: { label: `${TAG}_${randomUUID().slice(0, 6)}`, order: 999 } });
  sizeId = s.id;
  try {
    await run("Stock batches", cases);
  } finally {
    await cleanup();
    await prisma.$disconnect();
  }
})();
