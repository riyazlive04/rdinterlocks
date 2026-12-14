import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/db";

// GET /api/v1/wa-media/<token>/<name>
//
// Public on purpose: WASI/Meta fetch the file from here when sending a
// template with a media header, and they cannot log in. The 32-byte random
// token is the whole access check, so an unknown, mismatched or expired
// token gets the same 404 and the response never says which rows exist.
// The trailing <name> is only there so WhatsApp shows a sensible filename.

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(_req: NextRequest, { params }: { params: Promise<{ token: string; name: string }> }) {
  const { token, name } = await params;
  const media = await prisma.waMedia.findUnique({
    where: { token },
    select: { name: true, mimeType: true, data: true, expiresAt: true },
  });
  if (!media || media.name !== decodeURIComponent(name) || (media.expiresAt && media.expiresAt < new Date())) {
    return NextResponse.json({ error: "Not found." }, { status: 404 });
  }

  // shortcut: whole-file responses only (no Range), fine for ≤16 MB files
  // that WhatsApp downloads once; add Range if Safari preview ever matters.
  return new NextResponse(new Uint8Array(media.data), {
    headers: {
      "Content-Type": media.mimeType,
      "Content-Length": String(media.data.length),
      "Content-Disposition": `inline; filename="${media.name}"`,
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "private, max-age=300",
    },
  });
}
