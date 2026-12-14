import { notFound } from "next/navigation";
import { prisma } from "@/lib/db";
import { requireAdmin } from "@/lib/auth";
import { PageHeader } from "@/components/ui";
import { StepBuilder } from "./builder";
import { FLOW_EVENTS, type ParamMap } from "@/lib/wa-trigger";
import { setSequenceSteps } from "../../actions";

export default async function WaSequenceDetailPage({ params }: { params: Promise<{ id: string }> }) {
  await requireAdmin();
  const { id } = await params;

  const [sequence, templates, activeEnrollments, videos] = await Promise.all([
    prisma.waSequence.findUnique({
      where: { id },
      include: { steps: { orderBy: { stepOrder: "asc" } }, triggerStage: true },
    }),
    prisma.waTemplate.findMany({ where: { active: true }, orderBy: { name: "asc" } }),
    prisma.waEnrollment.count({ where: { sequenceId: id, status: "active" } }),
    prisma.waMedia.findMany({ where: { kind: "video" }, orderBy: { name: "asc" }, select: { id: true, name: true } }),
  ]);
  if (!sequence) notFound();

  return (
    <>
      <PageHeader
        title={sequence.name}
        sub={
          sequence.triggerEvent
            ? `Starts when: ${FLOW_EVENTS.find((e) => e.key === sequence.triggerEvent)?.label ?? sequence.triggerEvent}`
            : sequence.triggerStage
              ? `Starts when a lead enters "${sequence.triggerStage.name}"`
              : "Leads are added by hand"
        }
        back="/whatsapp/sequences"
      />
      <StepBuilder
        sequenceId={sequence.id}
        triggerEvent={sequence.triggerEvent}
        steps={sequence.steps.map((s) => ({
          id: s.id,
          stepOrder: s.stepOrder,
          delayMinutes: s.delayMinutes,
          templateId: s.templateId,
          mediaId: s.mediaId,
          paramMap: s.paramMap as ParamMap,
        }))}
        templates={templates.map((t) => ({
          id: t.id,
          name: t.name,
          approved: t.approved,
          needsVideo: t.headerType === "VIDEO",
          params: t.params,
          body: t.body,
        }))}
        videos={videos}
        activeEnrollments={activeEnrollments}
        onSave={setSequenceSteps}
      />
    </>
  );
}
