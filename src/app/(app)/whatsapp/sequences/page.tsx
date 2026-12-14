import { prisma } from "@/lib/db";
import { requireAdmin } from "@/lib/auth";
import { PageHeader } from "@/components/ui";
import { EVENT_PREFIX, FLOW_EVENTS } from "@/lib/wa-trigger";
import { SequenceList } from "./sequence-list";
import { createWaSequence, updateWaSequence, deleteWaSequence } from "../actions";

export default async function WaSequencesPage() {
  await requireAdmin();

  const [sequences, stages] = await Promise.all([
    prisma.waSequence.findMany({
      orderBy: { name: "asc" },
      include: {
        triggerStage: true,
        _count: { select: { steps: true, enrollments: true } },
        enrollments: { where: { status: "active" }, select: { id: true } },
      },
    }),
    prisma.leadStage.findMany({ where: { isActive: true }, orderBy: { sortOrder: "asc" } }),
  ]);

  return (
    <>
      <PageHeader
        title="Automation flows"
        sub="Messages sent automatically when something happens — a stage change, a quotation, a payment or a delivery"
        back="/whatsapp"
      />
      <SequenceList
        sequences={sequences.map((s) => ({
          id: s.id,
          name: s.name,
          active: s.active,
          triggerStageId: s.triggerEvent ? EVENT_PREFIX + s.triggerEvent : s.triggerStageId,
          triggerStageName: s.triggerEvent
            ? (FLOW_EVENTS.find((e) => e.key === s.triggerEvent)?.label ?? s.triggerEvent)
            : (s.triggerStage?.name ?? null),
          stopOnWonLost: s.stopOnWonLost,
          stepCount: s._count.steps,
          activeEnrollments: s.enrollments.length,
        }))}
        stages={stages.map((s) => ({ id: s.id, name: s.name }))}
        onCreate={createWaSequence}
        onUpdate={updateWaSequence}
        onDeactivate={deleteWaSequence}
      />
    </>
  );
}
