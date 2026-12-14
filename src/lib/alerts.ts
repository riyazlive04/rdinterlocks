import { prisma } from "./db";
import { readyBatchWhere } from "./delivery-sync";
import { outstandingByClient } from "./outstanding";
import { CLOSED_ORDER_STATUSES } from "./order-status";
import { endOfDay, formatINR, formatNumber, startOfDay, startOfMonth } from "./format";

// The owner's "High risk" dashboard alerts. Each limit is set in
// Settings → Alerts & limits (Settings.alertLimits); 0 turns that alert off.
// Raw materials use each material's own reorder level (Settings → Material stock).
export const ALERT_LIMITS = [
  { key: "minReadyBricks", label: "Minimum ready bricks (per size)", unit: "bricks", fallback: 0 },
  { key: "overdueTasks", label: "Overdue tasks", unit: "tasks", fallback: 1 },
  { key: "pendingPaymentApprovals", label: "Payments waiting for approval", unit: "payments", fallback: 1 },
  { key: "clientDues", label: "Total due from clients", unit: "₹", fallback: 0 },
  { key: "overdueDeliveries", label: "Orders past their delivery date", unit: "orders", fallback: 1 },
  { key: "vendorPaymentsMonth", label: "Vendor payments this month", unit: "₹", fallback: 0 },
  { key: "salaryMonth", label: "Salary paid this month", unit: "₹", fallback: 0 },
  { key: "dailyExpense", label: "Expenses today", unit: "₹", fallback: 0 },
] as const;

export type AlertLimitKey = (typeof ALERT_LIMITS)[number]["key"];
export type AlertLimits = Record<AlertLimitKey, number>;
export type RiskAlert = { key: string; title: string; detail: string; href: string };

/** Read the stored JSON defensively: anything missing or invalid falls back. */
export function parseAlertLimits(raw: unknown): AlertLimits {
  const bag = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const out = {} as AlertLimits;
  for (const l of ALERT_LIMITS) {
    const v = Number(bag[l.key]);
    out[l.key] = Number.isFinite(v) && v >= 0 ? v : l.fallback;
  }
  return out;
}

/** Pure decision for count/amount limits: reached when limit is on (> 0) and value ≥ limit. */
export function limitReached(value: number, limit: number): boolean {
  return limit > 0 && value >= limit;
}

export async function computeRiskAlerts(now: Date = new Date()): Promise<RiskAlert[]> {
  const settings = await prisma.settings.findUnique({ where: { id: "default" }, select: { alertLimits: true } });
  const L = parseAlertLimits(settings?.alertLimits);
  const today = startOfDay(now);
  const month = startOfMonth(now);

  const [materials, sizes, readyBySize, overdueTasks, pendingPayments, overdueDeliveries, vendorMonth, salaryMonth, expenseToday] =
    await Promise.all([
      prisma.materialStock.findMany({ where: { reorderAt: { gt: 0 } }, include: { material: true } }),
      // Only sizes the factory has ever made — a never-produced size is not "low".
      prisma.stockBatch.groupBy({ by: ["brickSizeId"] }),
      L.minReadyBricks > 0
        ? prisma.stockBatch.groupBy({
            by: ["brickSizeId"],
            where: { ...(await readyBatchWhere(now)), remaining: { gt: 0 } },
            _sum: { remaining: true },
          })
        : Promise.resolve([]),
      prisma.task.count({ where: { status: { not: "done" }, dueDate: { lt: today } } }),
      prisma.quotationPayment.count({ where: { status: "pending" } }),
      prisma.order.count({
        where: { status: { notIn: [...CLOSED_ORDER_STATUSES] }, expectedDeliveryDate: { lt: today } },
      }),
      prisma.vendorPayment.aggregate({ where: { date: { gte: month } }, _sum: { amount: true } }),
      prisma.cashEntry.aggregate({
        where: { source: "wage", direction: "out", date: { gte: month } },
        _sum: { amount: true },
      }),
      prisma.expense.aggregate({ where: { date: { gte: today, lte: endOfDay(now) } }, _sum: { amount: true } }),
    ]);

  const alerts: RiskAlert[] = [];

  for (const m of materials) {
    if (m.quantity <= m.reorderAt) {
      alerts.push({
        key: `material:${m.materialId}`,
        title: `${m.material.name} stock is low`,
        detail: `${formatNumber(m.quantity)} ${m.material.unit} left (minimum ${formatNumber(m.reorderAt)})`,
        href: "/settings/material-stock",
      });
    }
  }

  if (L.minReadyBricks > 0 && sizes.length) {
    const labels = new Map(
      (await prisma.brickSize.findMany({ select: { id: true, label: true } })).map((b) => [b.id, b.label])
    );
    const ready = new Map(readyBySize.map((r) => [r.brickSizeId, r._sum.remaining ?? 0]));
    for (const s of sizes) {
      const have = ready.get(s.brickSizeId) ?? 0;
      if (have < L.minReadyBricks) {
        alerts.push({
          key: `bricks:${s.brickSizeId}`,
          title: `${labels.get(s.brickSizeId) ?? "Brick"} ready stock is low`,
          detail: `${formatNumber(have)} ready (minimum ${formatNumber(L.minReadyBricks)})`,
          href: "/fulfilment",
        });
      }
    }
  }

  const counted: Array<[AlertLimitKey, number, string, (n: number) => string, string]> = [
    ["overdueTasks", overdueTasks, "Tasks are overdue", (n) => `${n} task(s) past their due date`, "/tasks"],
    ["pendingPaymentApprovals", pendingPayments, "Payments waiting for approval", (n) => `${n} payment(s) to approve`, "/payments"],
    ["overdueDeliveries", overdueDeliveries, "Deliveries are overdue", (n) => `${n} order(s) past their delivery date`, "/fulfilment"],
  ];
  for (const [key, n, title, detail, href] of counted) {
    if (limitReached(n, L[key])) alerts.push({ key, title, detail: detail(n), href });
  }

  const money: Array<[AlertLimitKey, number, string, string]> = [
    ["vendorPaymentsMonth", vendorMonth._sum.amount ?? 0, "Vendor payments reached the monthly limit", "/avm"],
    ["salaryMonth", salaryMonth._sum.amount ?? 0, "Salary payments reached the monthly limit", "/payroll"],
    ["dailyExpense", expenseToday._sum.amount ?? 0, "Today's expenses reached the daily limit", "/expense"],
  ];
  for (const [key, amount, title, href] of money) {
    if (limitReached(amount, L[key])) {
      alerts.push({ key, title, detail: `${formatINR(amount)} (limit ${formatINR(L[key])})`, href });
    }
  }

  if (L.clientDues > 0) {
    const dues = [...(await outstandingByClient(undefined, now)).values()].reduce((s, c) => s + c.debt, 0);
    if (limitReached(dues, L.clientDues)) {
      alerts.push({
        key: "clientDues",
        title: "Client dues reached the limit",
        detail: `${formatINR(dues)} due (limit ${formatINR(L.clientDues)})`,
        href: "/collections",
      });
    }
  }

  return alerts;
}
