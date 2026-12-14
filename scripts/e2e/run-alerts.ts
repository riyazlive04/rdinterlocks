/**
 * Dashboard "High risk" alerts (lib/alerts.ts): limits parse safely, and each
 * limit fires against real rows. SAFETY: local DB only; restores Settings.
 */
import { tc, eq, ok, run } from "./harness";
import { prisma } from "@/lib/db";
import { computeRiskAlerts, limitReached, parseAlertLimits } from "@/lib/alerts";

const url = process.env.DATABASE_URL ?? "";
if (!/@(localhost|127\.0\.0\.1|host\.docker\.internal)[:/]/.test(url) && process.env.E2E_ALLOW_REMOTE_DB !== "yes") {
  console.error("REFUSING TO RUN: DATABASE_URL is not local.");
  process.exit(2);
}

const cases = [
  tc("ALERT-01", "Limits parse defensively; 0 turns an alert off", () => {
    const l = parseAlertLimits({ overdueTasks: "3", dailyExpense: -5, clientDues: "abc" });
    eq("numeric string accepted", l.overdueTasks, 3);
    eq("negative falls back to default (off)", l.dailyExpense, 0);
    eq("garbage falls back", l.clientDues, 0);
    eq("missing count limit defaults to 1", l.overdueDeliveries, 1);
    eq("null settings parse", parseAlertLimits(null).minReadyBricks, 0);
    ok("limit 0 never fires", !limitReached(1e9, 0));
    ok("value at the limit fires", limitReached(5000, 5000));
    ok("below the limit does not", !limitReached(4999, 5000));
  }),

  tc("ALERT-02", "Each limit fires against real rows", async () => {
    const before = await prisma.settings.findUniqueOrThrow({ where: { id: "default" } });
    const mat = await prisma.material.findFirst({ include: { stock: true } });
    try {
      await prisma.settings.update({
        where: { id: "default" },
        data: { alertLimits: { minReadyBricks: 1e8, dailyExpense: 0, overdueTasks: 0, pendingPaymentApprovals: 0, overdueDeliveries: 0 } },
      });
      if (mat) {
        await prisma.materialStock.upsert({
          where: { materialId: mat.id },
          update: { quantity: 1, reorderAt: 10 },
          create: { materialId: mat.id, quantity: 1, reorderAt: 10 },
        });
      }
      const alerts = await computeRiskAlerts();
      ok("brick stock below an impossible minimum fires", alerts.some((a) => a.key.startsWith("bricks:")), JSON.stringify(alerts.map((a) => a.key)));
      if (mat) ok("material at/below reorder level fires", alerts.some((a) => a.key === `material:${mat.id}`));
      ok("switched-off limits do not fire", !alerts.some((a) => ["overdueTasks", "pendingPaymentApprovals", "overdueDeliveries", "dailyExpense"].includes(a.key)));
      ok("every alert links somewhere", alerts.every((a) => a.href.startsWith("/")));
    } finally {
      await prisma.settings.update({ where: { id: "default" }, data: { alertLimits: before.alertLimits ?? {} } });
      if (mat?.stock) {
        await prisma.materialStock.update({ where: { materialId: mat.id }, data: { quantity: mat.stock.quantity, reorderAt: mat.stock.reorderAt } });
      } else if (mat) {
        await prisma.materialStock.deleteMany({ where: { materialId: mat.id } });
      }
    }
  }),
];

(async () => {
  try {
    await run("Dashboard alerts", cases);
  } finally {
    await prisma.$disconnect();
  }
})();
