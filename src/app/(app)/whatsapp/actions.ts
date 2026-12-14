"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { requireArea, requireAdmin } from "@/lib/auth";
import { EVENT_PREFIX, isAfterSale, isFlowEvent, paramMapProblem, type ParamMap } from "@/lib/wa-trigger";

// Production builds hide a thrown server-action message, so the flow editor's
// actions return their validation errors instead. Auth stays outside: its
// redirect must still throw.
type Result<T = undefined> = { ok: true; value: T } | { error: string };
async function asResult<T>(fn: () => Promise<T>): Promise<Result<T>> {
  try {
    return { ok: true, value: await fn() };
  } catch (e) {
    if (e instanceof z.ZodError) return { error: e.issues[0]?.message ?? "Invalid input." };
    return { error: e instanceof Error ? e.message : "Save failed." };
  }
}

// ─── Templates (admin-only) ─────────────────────────────────────────────
// Records of Meta-approved templates. Nothing here ever sends a message —
// see lib/whatsapp-send.ts, which refuses to send anything that isn't
// approved:true here.

const templateSchema = z.object({
  name: z.string().min(1),
  language: z.string().min(1).default("en_US"),
  category: z.string().min(1).default("utility"),
  variableCount: z.number().int().nonnegative().default(0),
  approved: z.boolean().default(false),
});

export async function createWaTemplate(data: z.infer<typeof templateSchema>) {
  await requireAdmin();
  const p = templateSchema.parse(data);
  await prisma.waTemplate.create({ data: { ...p, name: p.name.trim() } });
  revalidatePath("/whatsapp/templates");
}

export async function updateWaTemplate(id: string, data: z.infer<typeof templateSchema>) {
  await requireAdmin();
  const p = templateSchema.parse(data);
  await prisma.waTemplate.update({
    where: { id },
    data: { ...p, name: p.name.trim() },
  });
  revalidatePath("/whatsapp/templates");
}

export async function deleteWaTemplate(id: string) {
  await requireAdmin();
  await prisma.waTemplate.update({ where: { id }, data: { active: false } });
  revalidatePath("/whatsapp/templates");
}

type WasiTemplate = {
  name: string;
  language: string;
  category: string;
  status: string;
  body: string | null;
  header_type: string | null;
};

/**
 * Pull every template from WASI and mirror it here: name, language,
 * category, approval status, placeholders and header type. WASI is the
 * source of truth for approval, so this is the only way `approved` should
 * flip to true for a WASI template.
 */
export async function syncWaTemplatesFromWasi(): Promise<{
  synced: number;
  approved: number;
}> {
  await requireAdmin();
  const key = process.env.WASI_API_KEY;
  if (!key) throw new Error("WASI is not configured on the server (WASI_API_KEY).");
  const base = (process.env.WASI_BASE_URL || "https://wasi.sirahagents.com").replace(/\/+$/, "");
  const res = await fetch(`${base}/api/v1/templates`, {
    headers: { Authorization: `Bearer ${key}` },
    signal: AbortSignal.timeout(30_000),
  });
  if (!res.ok) throw new Error(`WASI returned HTTP ${res.status} — templates were not synced.`);
  const list = (await res.json()) as WasiTemplate[];
  if (!Array.isArray(list)) throw new Error("WASI returned an unexpected response — templates were not synced.");

  let approved = 0;
  for (const t of list) {
    const params = [...new Set([...(t.body ?? "").matchAll(/\{\{\s*([a-z0-9_]+)\s*\}\}/g)].map((m) => m[1]))];
    const data = {
      language: t.language,
      category: t.category.toLowerCase(),
      approved: t.status === "approved",
      active: true,
      params,
      variableCount: params.length,
      body: t.body ?? "",
      headerType: (t.header_type || "NONE").toUpperCase(),
    };
    if (data.approved) approved++;
    await prisma.waTemplate.upsert({
      where: { name: t.name },
      update: data,
      create: { name: t.name, ...data },
    });
  }
  revalidatePath("/whatsapp/templates");
  return { synced: list.length, approved };
}

// ─── Videos (admin-only) ────────────────────────────────────────────────
// Uploads go through api/whatsapp/media (files are bigger than the
// server-action body limit); only deletion lives here.

export async function deleteWaVideo(id: string) {
  await requireAdmin();
  const used = await prisma.waSequenceStep.count({ where: { mediaId: id } });
  if (used > 0) {
    throw new Error(`This video is used by ${used} sequence step(s) — remove it from those steps first.`);
  }
  await prisma.waMedia.deleteMany({ where: { id, kind: "video" } });
  revalidatePath("/whatsapp/videos");
}

// ─── Sequences (admin-only) ─────────────────────────────────────────────

const sequenceSchema = z.object({
  name: z.string().min(1),
  triggerStageId: z.string().optional(),
  active: z.boolean().default(true),
  stopOnWonLost: z.boolean().default(true),
});

/** The trigger picker sends "" (manual), a stage id, or "event:<key>". */
async function triggerData(p: z.infer<typeof sequenceSchema>) {
  const t = p.triggerStageId ?? "";
  if (t.startsWith(EVENT_PREFIX)) {
    const event = t.slice(EVENT_PREFIX.length);
    if (!isFlowEvent(event)) throw new Error("Unknown trigger.");
    return {
      triggerStageId: null,
      triggerEvent: event,
      triggerOnQuoteSent: false,
      stopOnWonLost: isAfterSale(event) ? false : p.stopOnWonLost,
    };
  }
  if (
    t &&
    !(await prisma.leadStage.findUnique({
      where: { id: t },
      select: { id: true },
    }))
  ) {
    throw new Error("That stage no longer exists.");
  }
  return {
    triggerStageId: t || null,
    triggerEvent: null,
    triggerOnQuoteSent: false,
    stopOnWonLost: p.stopOnWonLost,
  };
}

export async function createWaSequence(data: z.infer<typeof sequenceSchema>): Promise<Result<string>> {
  await requireAdmin();
  return asResult(async () => {
    const p = sequenceSchema.parse(data);
    const seq = await prisma.waSequence.create({
      data: {
        name: p.name.trim(),
        ...(await triggerData(p)),
        active: p.active,
      },
    });
    revalidatePath("/whatsapp/sequences");
    return seq.id;
  });
}

export async function updateWaSequence(id: string, data: z.infer<typeof sequenceSchema>): Promise<Result> {
  await requireAdmin();
  return asResult(async () => {
    const p = sequenceSchema.parse(data);
    const before = await prisma.waSequence.findUnique({
      where: { id },
      select: { triggerEvent: true, triggerStageId: true },
    });
    if (!before) throw new Error("Flow not found.");
    const next = await triggerData(p);
    // Steps' field choices were checked against the old trigger; a payment
    // field, say, can't be filled once the trigger is no longer a payment.
    if (next.triggerEvent !== before.triggerEvent) {
      const steps = await prisma.waSequenceStep.findMany({
        where: { sequenceId: id },
        select: {
          stepOrder: true,
          paramMap: true,
          template: { select: { params: true } },
        },
      });
      for (const st of steps) {
        const problem = paramMapProblem(st.template.params, st.paramMap as ParamMap, next.triggerEvent);
        if (problem) throw new Error(`Step ${st.stepOrder}: ${problem} Fix the steps before changing the trigger.`);
      }
    }
    await prisma.waSequence.update({
      where: { id },
      data: { name: p.name.trim(), ...next, active: p.active },
    });
    revalidatePath("/whatsapp/sequences");
    revalidatePath(`/whatsapp/sequences/${id}`);
    return undefined;
  });
}

export async function deleteWaSequence(id: string) {
  await requireAdmin();
  await prisma.$transaction([
    prisma.waSequence.update({ where: { id }, data: { active: false } }),
    // A deactivated sequence must stop running, not just stop accepting new
    // enrollments — otherwise the tick endpoint would keep advancing leads
    // through a sequence the admin just turned off.
    prisma.waEnrollment.updateMany({
      where: { sequenceId: id, status: "active" },
      data: { status: "stopped", stopReason: "manual" },
    }),
  ]);
  revalidatePath("/whatsapp/sequences");
}

const stepSchema = z.object({
  stepOrder: z.number().int().positive(),
  delayMinutes: z.number().int().nonnegative(),
  templateId: z.string().min(1),
  mediaId: z.string().min(1).nullish(),
  // template placeholder → CRM field or fixed text; checked against the trigger below
  paramMap: z
    .record(
      z.union([z.object({ field: z.string().min(1) }).strict(), z.object({ text: z.string().max(500) }).strict()])
    )
    .default({}),
});

/**
 * Replaces every step of a sequence in one transaction. Blocked while any
 * lead is actively enrolled: a step id an active WaEnrollment.currentStepId
 * points at must never be deleted out from under it, and there's no safe way
 * to remap that reference across an arbitrary reorder/add/remove, so editing
 * requires the sequence to be clear of active enrollments first.
 */
export async function setSequenceSteps(sequenceId: string, steps: z.input<typeof stepSchema>[]): Promise<Result> {
  await requireAdmin();
  return asResult(async () => {
    const parsed = z.array(stepSchema).parse(steps);

    const sequence = await prisma.waSequence.findUnique({
      where: { id: sequenceId },
      select: { triggerEvent: true },
    });
    if (!sequence) throw new Error("Flow not found.");
    const activeCount = await prisma.waEnrollment.count({
      where: { sequenceId, status: "active" },
    });
    if (activeCount > 0) {
      throw new Error(
        `${activeCount} lead(s) are actively enrolled in this sequence — stop or wait for them to finish before editing its steps.`
      );
    }

    // A template with a media header can only ever be sent with a file, so a
    // step missing one is refused here rather than retried hourly by the tick.
    const templates = await prisma.waTemplate.findMany({
      where: { id: { in: parsed.map((s) => s.templateId) } },
      select: { id: true, name: true, headerType: true, params: true },
    });
    const videoIds = new Set(
      (
        await prisma.waMedia.findMany({
          where: {
            id: { in: parsed.flatMap((s) => (s.mediaId ? [s.mediaId] : [])) },
            kind: "video",
          },
          select: { id: true },
        })
      ).map((m) => m.id)
    );
    for (const s of parsed) {
      const t = templates.find((x) => x.id === s.templateId);
      if (!t) throw new Error(`Step ${s.stepOrder}: template not found.`);
      if (s.mediaId && !videoIds.has(s.mediaId)) throw new Error(`Step ${s.stepOrder}: video not found.`);
      if (t.headerType === "VIDEO" && !s.mediaId) throw new Error(`Step ${s.stepOrder}: ${t.name} needs a video.`);
      if (t.headerType !== "VIDEO" && s.mediaId) {
        throw new Error(`Step ${s.stepOrder}: ${t.name} has no video header, so it can't carry a video.`);
      }
      if (t.headerType === "IMAGE" || t.headerType === "DOCUMENT") {
        throw new Error(`Step ${s.stepOrder}: ${t.name} needs an image/document, which sequences don't support.`);
      }
      const problem = paramMapProblem(t.params, s.paramMap, sequence.triggerEvent);
      if (problem) throw new Error(`Step ${s.stepOrder} (${t.name}): ${problem}`);
    }

    await prisma.$transaction(async (tx) => {
      await tx.waSequenceStep.deleteMany({ where: { sequenceId } });
      if (parsed.length > 0) {
        await tx.waSequenceStep.createMany({
          data: parsed.map((s) => ({
            sequenceId,
            stepOrder: s.stepOrder,
            delayMinutes: s.delayMinutes,
            templateId: s.templateId,
            mediaId: s.mediaId ?? null,
            // only this template's placeholders, so a template swap leaves no stale keys
            paramMap: Object.fromEntries(
              Object.entries(s.paramMap).filter(([k]) =>
                templates.find((x) => x.id === s.templateId)!.params.includes(k)
              )
            ),
          })),
        });
      }
    });

    revalidatePath("/whatsapp/sequences");
    revalidatePath(`/whatsapp/sequences/${sequenceId}`);
    return undefined;
  });
}

// ─── Enrollment (any user with whatsapp access) ─────────────────────────

const enrollSchema = z.object({
  leadId: z.string().min(1),
  sequenceId: z.string().min(1),
});

export async function enrollLeadInSequence(input: z.infer<typeof enrollSchema>) {
  await requireArea("whatsapp");
  const p = enrollSchema.parse(input);

  const [lead, sequence] = await Promise.all([
    prisma.lead.findUnique({
      where: { id: p.leadId },
      include: { stage: true },
    }),
    prisma.waSequence.findUnique({
      where: { id: p.sequenceId },
      include: { steps: { orderBy: { stepOrder: "asc" } } },
    }),
  ]);
  if (!lead) throw new Error("Lead not found.");
  if (!sequence || !sequence.active) throw new Error("Sequence is not available.");
  if (sequence.steps.length === 0) throw new Error("This sequence has no steps configured yet.");
  if (lead.whatsappOptOut) throw new Error("This lead has opted out of WhatsApp messages.");
  if (sequence.stopOnWonLost && lead.stage && (lead.stage.isWon || lead.stage.isLost)) {
    throw new Error("This lead is on a won/lost stage and this flow stops for won/lost leads.");
  }

  const firstStep = sequence.steps[0];
  await prisma.waEnrollment.upsert({
    where: {
      leadId_sequenceId: { leadId: p.leadId, sequenceId: p.sequenceId },
    },
    update: {
      status: "active",
      stopReason: null,
      currentStepId: firstStep.id,
      nextRunAt: new Date(Date.now() + firstStep.delayMinutes * 60_000),
      context: {}, // started by hand: fields come from the lead's latest quotation
    },
    create: {
      leadId: p.leadId,
      sequenceId: p.sequenceId,
      currentStepId: firstStep.id,
      nextRunAt: new Date(Date.now() + firstStep.delayMinutes * 60_000),
    },
  });

  revalidatePath(`/leads/${p.leadId}`);
  revalidatePath("/whatsapp");
}

export async function stopEnrollment(id: string) {
  await requireArea("whatsapp");
  const enrollment = await prisma.waEnrollment.update({
    where: { id },
    data: { status: "stopped", stopReason: "manual" },
  });
  revalidatePath(`/leads/${enrollment.leadId}`);
  revalidatePath("/whatsapp");
}

// ─── Chatbot replies (admin-only) ───────────────────────────────────────
// Answers to incoming customer messages; matched in lib/whatsapp-inbound.ts.

const autoReplySchema = z
  .object({
    name: z.string().trim().min(1, "Give the rule a name.").max(80),
    matchType: z.enum(["contains", "exact", "any"]),
    keywords: z.array(z.string().trim().max(60)).max(30),
    replyText: z.string().trim().min(1, "Type the reply.").max(1000, "Keep the reply under 1,000 characters."),
    active: z.boolean(),
    sortOrder: z.number().int().min(0).max(9999),
  })
  .transform((r) => ({ ...r, keywords: r.matchType === "any" ? [] : [...new Set(r.keywords.filter(Boolean))] }))
  .refine((r) => r.matchType === "any" || r.keywords.length > 0, "Add at least one keyword.");

export async function saveWaAutoReply(id: string | null, data: z.input<typeof autoReplySchema>): Promise<Result> {
  await requireAdmin();
  return asResult(async () => {
    const r = autoReplySchema.parse(data);
    // Only one fallback can ever answer, so a second active one would silently never run.
    if (r.matchType === "any" && r.active) {
      const other = await prisma.waAutoReply.findFirst({
        where: { matchType: "any", active: true, ...(id ? { id: { not: id } } : {}) },
        select: { name: true },
      });
      if (other) throw new Error(`"${other.name}" already answers any message — turn it off first.`);
    }
    if (id) await prisma.waAutoReply.update({ where: { id }, data: r });
    else await prisma.waAutoReply.create({ data: r });
    revalidatePath("/whatsapp/auto-replies");
    return undefined;
  });
}

export async function deleteWaAutoReply(id: string): Promise<void> {
  await requireAdmin();
  await prisma.waAutoReply.deleteMany({ where: { id } });
  revalidatePath("/whatsapp/auto-replies");
}
