import { NextRequest, NextResponse } from "next/server";
import { revalidatePath } from "next/cache";
import { prisma } from "@/lib/db";
import { getSession } from "@/lib/auth";
import { isAdmin } from "@/lib/access";
import { newMediaToken, safeMediaName, sha256, videoProblem } from "@/lib/wa-media";

// POST /api/whatsapp/media — upload a WhatsApp video, or replace one.
//
// A route handler rather than a server action: videos run to 16 MB and the
// server-action body limit is 4.4 MB (next.config). Admin-only, like the
// rest of the WhatsApp setup screens.
//
// Form fields: file (MP4), replaceId (optional — the WaMedia to overwrite).
// Replacing keeps the row, so every sequence step using it picks up the new
// video without being edited, and rotates the token so WhatsApp can never
// serve a cached copy of the old file from the old URL.

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  const session = await getSession();
  if (!session || !isAdmin(session.role)) {
    return NextResponse.json({ error: "Only an admin can manage WhatsApp videos." }, { status: 403 });
  }

  const form = await req.formData().catch(() => null);
  const file = form?.get("file");
  if (!(file instanceof File)) return NextResponse.json({ error: "Choose a video file." }, { status: 400 });

  const bytes = new Uint8Array(await file.arrayBuffer());
  const problem = videoProblem(file, bytes.subarray(0, 12));
  if (problem) return NextResponse.json({ error: problem }, { status: 400 });

  const data = {
    name: safeMediaName(file.name, "mp4"),
    mimeType: "video/mp4",
    byteSize: bytes.length,
    sha256: sha256(bytes),
    data: Buffer.from(bytes),
    token: newMediaToken(),
    uploadedById: session.userId,
  };

  const replaceId = form?.get("replaceId");
  let media;
  if (typeof replaceId === "string" && replaceId) {
    const existing = await prisma.waMedia.findUnique({ where: { id: replaceId }, select: { kind: true } });
    if (existing?.kind !== "video") return NextResponse.json({ error: "Video not found." }, { status: 404 });
    media = await prisma.waMedia.update({ where: { id: replaceId }, data, select: { id: true, name: true } });
  } else {
    media = await prisma.waMedia.create({ data: { ...data, kind: "video" }, select: { id: true, name: true } });
  }

  revalidatePath("/whatsapp/videos");
  return NextResponse.json(media);
}
