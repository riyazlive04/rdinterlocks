import { prisma } from "@/lib/db";
import { requireAdmin } from "@/lib/auth";
import { PageHeader } from "@/components/ui";
import { deleteWaVideo } from "../actions";
import { VideoLibrary } from "./video-library";

export default async function WaVideosPage() {
  await requireAdmin();
  const videos = await prisma.waMedia.findMany({
    where: { kind: "video" },
    orderBy: { name: "asc" },
    select: {
      id: true,
      name: true,
      byteSize: true,
      token: true,
      updatedAt: true,
      steps: { select: { stepOrder: true, sequence: { select: { name: true } } } },
    },
  });

  return (
    <>
      <PageHeader
        title="WhatsApp videos"
        sub="Videos sent by sequence steps (e.g. after a quotation). Replacing a video changes what the next send uses — no Meta re-approval needed."
        back="/whatsapp"
      />
      <VideoLibrary
        videos={videos.map((v) => ({
          id: v.id,
          name: v.name,
          byteSize: v.byteSize,
          // Same-origin path for the in-page preview; WhatsApp uses the full
          // PUBLIC_BASE_URL form of this from lib/wa-media.
          src: `/api/v1/wa-media/${v.token}/${encodeURIComponent(v.name)}`,
          updatedAt: v.updatedAt.toISOString(),
          usedBy: v.steps.map((s) => `${s.sequence.name} · step ${s.stepOrder}`),
        }))}
        onDelete={deleteWaVideo}
      />
    </>
  );
}
