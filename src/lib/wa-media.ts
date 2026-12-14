import { createHash, randomBytes } from "crypto";
import { prisma } from "./db";

// Files WhatsApp fetches by URL when a template has a media header: CRM-
// uploaded videos and per-send copies of quotation PDFs. See WaMedia in
// prisma/schema.prisma for why the bytes live in the database.

/** WhatsApp's own ceiling for a video message. */
export const MAX_VIDEO_BYTES = 16 * 1024 * 1024;

/** A quotation copy only has to live until WASI/Meta has fetched it. */
const QUOTATION_LINK_TTL_MS = 7 * 86400000;

/**
 * Why this upload may not be used as a WhatsApp video, or null if it may.
 * Checks the bytes, not just the declared type: an MP4 carries "ftyp" at
 * offset 4, and anything else would only fail later inside Meta.
 */
export function videoProblem(file: { size: number; type: string }, head: Uint8Array): string | null {
  if (!file.size) return "That file is empty.";
  if (file.size > MAX_VIDEO_BYTES) return "WhatsApp videos must be 16 MB or smaller.";
  const ftyp = head.length >= 8 && String.fromCharCode(...head.subarray(4, 8)) === "ftyp";
  if (file.type !== "video/mp4" || !ftyp) return "Upload an MP4 video.";
  return null;
}

export function newMediaToken(): string {
  return randomBytes(32).toString("base64url");
}

export function sha256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

/** Keeps a name safe for a URL path segment and a Content-Disposition header. */
export function safeMediaName(name: string, ext: string): string {
  const base = name.replace(/\.[^.]*$/, "").replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 80);
  return `${base || "file"}.${ext}`;
}

/**
 * The public URL WhatsApp fetches. Null when PUBLIC_BASE_URL is unset — a
 * localhost or private URL would only fail inside Meta, so callers refuse.
 */
export function mediaUrl(media: { token: string; name: string }): string | null {
  const base = (process.env.PUBLIC_BASE_URL ?? "").replace(/\/+$/, "");
  if (!/^https:\/\//.test(base)) return null;
  return `${base}/api/v1/wa-media/${media.token}/${encodeURIComponent(media.name)}`;
}

/** A temporary public copy of a frozen quotation PDF, for one WhatsApp send. */
export async function createQuotationMedia(number: string, pdf: Uint8Array) {
  // Expired copies are useless; clearing them here keeps the table small
  // without a separate cleanup job.
  await prisma.waMedia.deleteMany({ where: { kind: "quotation", expiresAt: { lt: new Date() } } });
  return prisma.waMedia.create({
    data: {
      kind: "quotation",
      name: safeMediaName(`Quotation-${number}`, "pdf"),
      mimeType: "application/pdf",
      byteSize: pdf.length,
      sha256: sha256(pdf),
      data: Buffer.from(pdf),
      token: newMediaToken(),
      expiresAt: new Date(Date.now() + QUOTATION_LINK_TTL_MS),
    },
  });
}
