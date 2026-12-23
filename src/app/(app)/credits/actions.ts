"use server";

import { revalidatePath } from "next/cache";
import { prisma } from "@/lib/db";
import { requireAdmin } from "@/lib/auth";

// Admin actions for the /credits page.
// requireAdmin() covers owner | admin | manager — same gate as /settings.

export async function recordTopUp(data: { rupees: number; note: string }) {
  const session = await requireAdmin();
  const rupees = Number(data.rupees);
  if (!Number.isFinite(rupees) || rupees <= 0) {
    throw new Error("Top-up amount must be a positive number of rupees.");
  }
  // Round to paise. Admin types rupees (₹) with optional decimals.
  const paise = Math.round(rupees * 100);
  await prisma.creditLedger.create({
    data: {
      kind: "topup",
      paise,
      note: data.note.trim() || null,
      createdById: session.userId,
    },
  });
  revalidatePath("/credits");
}

export async function setTranscriptionEnabled(enabled: boolean) {
  await requireAdmin();
  if (typeof enabled !== "boolean") throw new Error("Invalid value.");
  await prisma.settings.upsert({
    where: { id: "default" },
    update: { transcriptionEnabled: enabled },
    create: { id: "default", transcriptionEnabled: enabled },
  });
  revalidatePath("/credits");
}

export async function recordAdjustment(data: { rupees: number; note: string }) {
  const session = await requireAdmin();
  const rupees = Number(data.rupees);
  if (!Number.isFinite(rupees) || rupees === 0) {
    throw new Error("Adjustment must be non-zero (positive to credit, negative to debit).");
  }
  const note = data.note.trim();
  if (!note) throw new Error("An adjustment needs a note — explain why.");
  const paise = Math.round(rupees * 100);
  await prisma.creditLedger.create({
    data: { kind: "adjustment", paise, note, createdById: session.userId },
  });
  revalidatePath("/credits");
}
