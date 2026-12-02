"use server";

import { revalidatePath } from "next/cache";
import { requireArea } from "@/lib/auth";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { startOfDay } from "@/lib/format";

export async function setAttendance(
  userId: string,
  date: string,
  status: "present" | "absent" | "leave" | "half"
) {
  await requireArea("employees");
  const d = startOfDay(new Date(date));
  await prisma.employeeAttendance.upsert({
    where: { date_userId: { date: d, userId } },
    update: { status },
    create: { date: d, userId, status },
  });
  revalidatePath("/employees");
  revalidatePath(`/employees/${userId}`);
}

const advanceSchema = z.object({
  date: z.string(),
  userId: z.string().min(1),
  amount: z.number().positive(),
  notes: z.string().optional(),
  method: z.enum(["cash", "gpay", "bank", "upi", "cheque"]).default("cash"),
});

export async function giveEmployeeAdvance(input: z.infer<typeof advanceSchema>) {
  await requireArea("employees");
  const p = advanceSchema.parse(input);
  const emp = await prisma.user.findUnique({ where: { id: p.userId } });
  if (!emp) throw new Error("Employee not found");
  await prisma.cashEntry.create({
    data: {
      date: new Date(p.date),
      amount: p.amount,
      direction: "out",
      source: "advance",
      category: "Employee advance",
      title: `${emp.name} - advance`,
      notes: p.notes,
      method: p.method,
      advance: {
        create: {
          date: new Date(p.date),
          personType: "employee",
          userId: p.userId,
          amount: p.amount,
          notes: p.notes,
        },
      },
    },
  });
  revalidatePath("/employees");
  revalidatePath(`/employees/${p.userId}`);
  revalidatePath("/cash");
}

const payoutSchema = z.object({
  userId: z.string().min(1),
  date: z.string(),
  periodStart: z.string(),
  periodEnd: z.string(),
  baseAmount: z.number().nonnegative(),
  bonus: z.number().nonnegative().default(0),
  deductions: z.number().nonnegative().default(0),
  advancesSettled: z.number().nonnegative().default(0),
  notes: z.string().optional(),
  method: z.enum(["cash", "gpay", "bank", "upi", "cheque"]).default("cash"),
});

export async function recordPayout(input: z.infer<typeof payoutSchema>) {
  await requireArea("employees");
  const p = payoutSchema.parse(input);
  const emp = await prisma.user.findUnique({ where: { id: p.userId } });
  if (!emp) throw new Error("Employee not found");
  const net = p.baseAmount + p.bonus - p.deductions - p.advancesSettled;
  // A negative "out" entry would ADD to cash in hand.
  if (net < 0) throw new Error("Deductions and advances settled are more than base pay plus bonus");

  await prisma.cashEntry.create({
    data: {
      date: new Date(p.date),
      amount: net,
      direction: "out",
      source: "wage",
      category: "Salary",
      title: `${emp.name} - salary`,
      notes: p.notes,
      method: p.method,
      employeePayout: {
        create: {
          date: new Date(p.date),
          userId: p.userId,
          periodStart: new Date(p.periodStart),
          periodEnd: new Date(p.periodEnd),
          baseAmount: p.baseAmount,
          bonus: p.bonus,
          deductions: p.deductions,
          advancesSettled: p.advancesSettled,
          netPaid: net,
          notes: p.notes,
        },
      },
    },
  });

  // Mark advances as settled (greedy by date until budget exhausted)
  let remaining = p.advancesSettled;
  if (remaining > 0) {
    const open = await prisma.advance.findMany({
      where: { userId: p.userId, settled: false },
      orderBy: { date: "asc" },
    });
    for (const a of open) {
      if (remaining <= 0) break;
      if (a.amount <= remaining) {
        await prisma.advance.update({ where: { id: a.id }, data: { settled: true } });
        remaining -= a.amount;
      } else {
        // partial - leave rest unsettled
        remaining = 0;
      }
    }
  }

  revalidatePath(`/employees/${p.userId}`);
  revalidatePath("/employees");
  revalidatePath("/cash");
}
