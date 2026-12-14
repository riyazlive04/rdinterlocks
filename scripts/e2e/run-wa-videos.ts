/**
 * WhatsApp quotation videos (build-docs/features/whatsapp-quotation-videos.md):
 * upload validation, the public media route, the tick sending a step's video
 * through WASI, and enrolment only when a quotation is sent on WhatsApp.
 * SAFETY: local DB only; WASI is stubbed; restores Settings.
 */
import { randomUUID } from "crypto";
import { NextRequest } from "next/server";
import { tc, eq, ok, run } from "./harness";
import { prisma } from "@/lib/db";
import { mediaUrl, newMediaToken, safeMediaName, videoProblem, MAX_VIDEO_BYTES, createQuotationMedia } from "@/lib/wa-media";
import { resolveTemplateParams } from "@/lib/whatsapp-send";
import { triggerWaSequencesForStage, triggerWaEvent } from "@/lib/lead-stage";

const url = process.env.DATABASE_URL ?? "";
if (!/@(localhost|127\.0\.0\.1|host\.docker\.internal)[:/]/.test(url) && process.env.E2E_ALLOW_REMOTE_DB !== "yes") {
  console.error("REFUSING TO RUN: DATABASE_URL is not local.");
  process.exit(2);
}

process.env.WASI_API_KEY = "e2e-wasi-key";
process.env.WASI_CLIENT_ID = "e2e-client";
process.env.WASI_BASE_URL = "https://wasi.test";
process.env.PUBLIC_BASE_URL = "https://crm.example.test";
process.env.CRON_API_KEY = "e2e-cron-key";

type Call = { url: string; body: Record<string, unknown> };
let calls: Call[] = [];
const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
  const u = String(input);
  if (!u.startsWith("https://wasi.test/")) return realFetch(input as string, init);
  calls.push({ url: u, body: JSON.parse(String(init?.body ?? "{}")) });
  return new Response(JSON.stringify({ id: `hub.${randomUUID()}` }), { status: 200, headers: { "content-type": "application/json" } });
}) as typeof fetch;

const TAG = "E2E_WAV";
const uniq = () => `${TAG}_${randomUUID().slice(0, 8)}`;
const MP4_HEAD = new Uint8Array([0, 0, 0, 0x18, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d]); // ....ftypisom

async function makeLead() {
  return prisma.lead.create({
    data: { callId: uniq(), contactKey: String(9000000000 + Math.floor(Math.random() * 999999999)), customerName: "Ramesh", phoneNumber: "9876543210", notes: TAG },
  });
}

async function makeVideo() {
  const bytes = Buffer.concat([Buffer.from(MP4_HEAD), Buffer.alloc(100)]);
  return prisma.waMedia.create({
    data: { kind: "video", name: `${uniq()}.mp4`, mimeType: "video/mp4", byteSize: bytes.length, sha256: "x", data: bytes, token: newMediaToken() },
  });
}

async function makeVideoTemplate() {
  return prisma.waTemplate.create({
    data: { name: `${TAG.toLowerCase()}_${randomUUID().slice(0, 8)}`, language: "ta", approved: true, headerType: "VIDEO", params: ["customer_name"] },
  });
}

async function makeVideoSequence(opts: { onQuoteSent?: boolean; triggerStageId?: string } = {}) {
  const template = await makeVideoTemplate();
  const [v1, v2, v3] = [await makeVideo(), await makeVideo(), await makeVideo()];
  return prisma.waSequence.create({
    data: {
      name: uniq(),
      triggerEvent: opts.onQuoteSent ? "quote_sent" : null,
      triggerStageId: opts.triggerStageId ?? null,
      steps: {
        create: [
          { stepOrder: 1, delayMinutes: 900, templateId: template.id, mediaId: v1.id },
          { stepOrder: 2, delayMinutes: 1980, templateId: template.id, mediaId: v2.id },
          { stepOrder: 3, delayMinutes: 2880, templateId: template.id, mediaId: v3.id },
        ],
      },
    },
    include: { steps: { orderBy: { stepOrder: "asc" }, include: { media: true } } },
  });
}

async function runTick() {
  const { POST } = await import("../../src/app/api/v1/whatsapp/tick/route");
  const res = await POST(new NextRequest("http://localhost/api/v1/whatsapp/tick", { method: "POST", headers: { authorization: "Bearer e2e-cron-key" } }));
  return res.json();
}

const cases = [
  tc("WAV-01", "Video uploads are MP4, non-empty and at most 16 MB", () => {
    eq("a real MP4 passes", videoProblem({ size: 1000, type: "video/mp4" }, MP4_HEAD), null);
    ok("an empty file is refused", !!videoProblem({ size: 0, type: "video/mp4" }, MP4_HEAD));
    ok("over 16 MB is refused", /16 MB/.test(videoProblem({ size: MAX_VIDEO_BYTES + 1, type: "video/mp4" }, MP4_HEAD) ?? ""));
    ok("a renamed non-MP4 is refused by its bytes", !!videoProblem({ size: 1000, type: "video/mp4" }, new Uint8Array(12)));
    ok("a non-MP4 type is refused", !!videoProblem({ size: 1000, type: "video/quicktime" }, MP4_HEAD));
    eq("names are made URL- and header-safe", safeMediaName('my "site" video?.MOV', "mp4"), "my-site-video.mp4");
  }),

  tc("WAV-02", "Template params: customer_name defaults to the lead; a gap refuses", () => {
    eq("defaults from the lead", JSON.stringify(resolveTemplateParams(["customer_name"], {}, "Ramesh")), '{"params":{"customer_name":"Ramesh"}}');
    eq("a blank value is missing", JSON.stringify(resolveTemplateParams(["customer_name", "brick_count"], { brick_count: " " }, "Ramesh")), '{"missing":"brick_count"}');
  }),

  tc("WAV-03", "Media URLs are public HTTPS only, and the route serves only a live token", async () => {
    const video = await makeVideo();
    const before = process.env.PUBLIC_BASE_URL;
    process.env.PUBLIC_BASE_URL = "http://localhost:3000";
    eq("no URL without an https base (WhatsApp could not fetch it)", mediaUrl(video), null);
    process.env.PUBLIC_BASE_URL = before;
    ok("an https URL carries the token", mediaUrl(video)?.includes(video.token) ?? false);

    const { GET } = await import("../../src/app/api/v1/wa-media/[token]/[name]/route");
    const get = (token: string, name: string) =>
      GET(new NextRequest(`http://localhost/api/v1/wa-media/${token}/${name}`), { params: Promise.resolve({ token, name }) });
    const res = await get(video.token, video.name);
    eq("a live token serves the file", res.status, 200);
    eq("as MP4", res.headers.get("content-type"), "video/mp4");
    eq("the whole file", (await res.arrayBuffer()).byteLength, video.byteSize);
    eq("an unknown token is 404", (await get(newMediaToken(), video.name)).status, 404);
    eq("the right token with the wrong name is 404", (await get(video.token, "other.mp4")).status, 404);

    const pdf = await createQuotationMedia("RD/Q/TEST", Buffer.from("%PDF-1.4 test"));
    eq("a quotation copy is served", (await get(pdf.token, pdf.name)).status, 200);
    await prisma.waMedia.update({ where: { id: pdf.id }, data: { expiresAt: new Date(Date.now() - 1000) } });
    eq("an expired quotation copy is 404", (await get(pdf.token, pdf.name)).status, 404);
  }),

  tc("WAV-04", "Videos start only when a quotation is sent, not when a lead reaches a stage", async () => {
    const quoted = await prisma.leadStage.findFirst({ where: { slug: "quoted" } });
    const onSend = await makeVideoSequence({ onQuoteSent: true });
    const onStage = await makeVideoSequence({ triggerStageId: quoted?.id });
    const lead = await makeLead();

    if (quoted) await triggerWaSequencesForStage(prisma, lead.id, quoted.id);
    eq("reaching Quoted does not start the video sequence", await prisma.waEnrollment.count({ where: { leadId: lead.id, sequenceId: onSend.id } }), 0);
    if (quoted) eq("(a stage sequence still starts on the stage)", await prisma.waEnrollment.count({ where: { leadId: lead.id, sequenceId: onStage.id } }), 1);

    const t0 = Date.now();
    await triggerWaEvent(prisma, "quote_sent", lead.id, {});
    const e = await prisma.waEnrollment.findFirstOrThrow({ where: { leadId: lead.id, sequenceId: onSend.id } });
    eq("sending the quotation starts it at step 1", e.currentStepId, onSend.steps[0].id);
    const due = (e.nextRunAt?.getTime() ?? 0) - t0;
    ok("first video due ~15 h later", Math.abs(due - 900 * 60_000) < 60_000, `${due}`);

    const optedOut = await makeLead();
    await prisma.lead.update({ where: { id: optedOut.id }, data: { whatsappOptOut: true } });
    await triggerWaEvent(prisma, "quote_sent", optedOut.id, {});
    eq("an opted-out lead is never enrolled", await prisma.waEnrollment.count({ where: { leadId: optedOut.id } }), 0);
  }),

  tc("WAV-05", "The tick sends each step's video via WASI and schedules the next one", async () => {
    const before = await prisma.settings.findUniqueOrThrow({ where: { id: "default" } });
    await prisma.settings.update({ where: { id: "default" }, data: { waQuietHoursStart: 9, waQuietHoursEnd: 9, waDailyCapPerLead: 10 } });
    try {
      // Only this suite's enrollment is due, so other test data can't interfere.
      await prisma.waEnrollment.updateMany({ where: { status: "active" }, data: { nextRunAt: new Date(Date.now() + 86400000) } });
      const seq = await makeVideoSequence({ onQuoteSent: true });
      const lead = await makeLead();
      await prisma.waEnrollment.create({
        data: { leadId: lead.id, sequenceId: seq.id, currentStepId: seq.steps[0].id, nextRunAt: new Date(Date.now() - 1000) },
      });

      calls = [];
      const t0 = Date.now();
      const r = await runTick();
      eq("one message sent", r.results?.sent, 1);
      const body = calls[0]?.body ?? {};
      eq("sent to the lead", body.to, "919876543210");
      eq("with the step's template", body.template, seq.steps[0].templateId && (await prisma.waTemplate.findUniqueOrThrow({ where: { id: seq.steps[0].templateId } })).name);
      eq("the customer's name filled in", (body.params as Record<string, string>)?.customer_name, "Ramesh");
      eq("and step 1's video as the header", body.headerMediaUrl, mediaUrl(seq.steps[0].media!));

      const e = await prisma.waEnrollment.findFirstOrThrow({ where: { leadId: lead.id, sequenceId: seq.id } });
      eq("the enrollment moves to step 2", e.currentStepId, seq.steps[1].id);
      const due = (e.nextRunAt?.getTime() ?? 0) - t0;
      ok("due 33 h later (48 h after the quotation)", Math.abs(due - 1980 * 60_000) < 120_000, `${due}`);

      // A replaced video (same row, new token) is what the next send uses.
      const newToken = newMediaToken();
      await prisma.waMedia.update({ where: { id: seq.steps[1].mediaId! }, data: { token: newToken } });
      await prisma.waEnrollment.update({ where: { id: e.id }, data: { nextRunAt: new Date(Date.now() - 1000) } });
      calls = [];
      await runTick();
      ok("the replaced video's new URL is sent", String(calls[0]?.body.headerMediaUrl).includes(newToken), String(calls[0]?.body.headerMediaUrl));

      // A video template step with its video gone is refused, never sent bare.
      await prisma.waSequenceStep.update({ where: { id: seq.steps[2].id }, data: { mediaId: null } });
      await prisma.waEnrollment.update({ where: { id: e.id }, data: { nextRunAt: new Date(Date.now() - 1000) } });
      calls = [];
      const r3 = await runTick();
      eq("a video step without a video is refused", r3.results?.refused, 1);
      eq("and WASI is not called", calls.length, 0);
    } finally {
      await prisma.settings.update({
        where: { id: "default" },
        data: { waQuietHoursStart: before.waQuietHoursStart, waQuietHoursEnd: before.waQuietHoursEnd, waDailyCapPerLead: before.waDailyCapPerLead },
      });
    }
  }),
];

run("WhatsApp quotation videos", cases)
  .finally(async () => {
    // Clean up everything this suite made.
    const leads = await prisma.lead.findMany({ where: { notes: TAG }, select: { id: true } });
    const ids = leads.map((l) => l.id);
    await prisma.waMessage.deleteMany({ where: { leadId: { in: ids } } });
    await prisma.waEnrollment.deleteMany({ where: { leadId: { in: ids } } });
    await prisma.waEnrollment.deleteMany({ where: { sequence: { name: { startsWith: TAG } } } });
    await prisma.waSequence.deleteMany({ where: { name: { startsWith: TAG } } });
    await prisma.waTemplate.deleteMany({ where: { name: { startsWith: TAG.toLowerCase() } } });
    await prisma.waMedia.deleteMany({ where: { OR: [{ name: { startsWith: TAG } }, { name: { startsWith: "Quotation-RD-Q-TEST" } }] } });
    await prisma.lead.deleteMany({ where: { id: { in: ids } } });
    await prisma.$disconnect();
  });
