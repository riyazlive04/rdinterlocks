/**
 * Backfilled Auratel calls (build-docs/features/lead-backfill-dates.md): a call
 * older than a day keeps its real date on the new lead and never starts a
 * stage-triggered WhatsApp flow; a fresh call behaves exactly as before.
 * SAFETY: local DB only; everything it creates is tagged and deleted.
 */
import { randomUUID } from "crypto";
import { tc, eq, ok, run } from "./harness";
import { prisma } from "@/lib/db";
import { backfilledCallAt, importLead, normalizeLeadPayload } from "@/lib/leads-import";
import { resolveStageBySlug } from "@/lib/lead-stage";

const url = process.env.DATABASE_URL ?? "";
if (!/@(localhost|127\.0\.0\.1|host\.docker\.internal)[:/]/.test(url) && process.env.E2E_ALLOW_REMOTE_DB !== "yes") {
  console.error("REFUSING TO RUN: DATABASE_URL is not local.");
  process.exit(2);
}

const TAG = `E2E-BF-${randomUUID().slice(0, 6)}`;
const NOW = Date.UTC(2026, 11, 29, 10, 0, 0);
const iso = (msAgo: number) => new Date(NOW - msAgo).toISOString();
const HOUR = 3600_000;

/** An Auratel-shaped payload (RD's field map), untranscribed: no facts. */
function payload(callStartedAt: string) {
  const n = `9198${Math.floor(Math.random() * 1e8).toString().padStart(8, "0")}`;
  return {
    callId: randomUUID(),
    contactKey: `${TAG}-${n}`,
    contactName: `${TAG} caller`,
    phoneNumber: n,
    callDirection: "outgoing",
    callStartedAt,
  };
}

async function importIt(body: Record<string, unknown>) {
  const { values, extra } = normalizeLeadPayload(body);
  const r = await importLead(values, extra);
  return prisma.lead.findUniqueOrThrow({ where: { id: r.lead!.id } });
}

let flowId = "";

void run("lead backfill dates", [
  tc("BF1", "backfilledCallAt accepts only plausible past calls older than a day", () => {
    eq("2 days old -> the call date", backfilledCallAt({ callStartedAt: iso(48 * HOUR) }, NOW)?.toISOString(), iso(48 * HOUR));
    eq("1 hour old -> not a backfill", backfilledCallAt({ callStartedAt: iso(HOUR) }, NOW), null);
    eq("future -> ignored", backfilledCallAt({ callStartedAt: iso(-48 * HOUR) }, NOW), null);
    eq("garbage -> ignored", backfilledCallAt({ callStartedAt: "not a date" }, NOW), null);
    eq("before 2020 -> ignored", backfilledCallAt({ callStartedAt: "2019-06-01T00:00:00Z" }, NOW), null);
    eq("number -> ignored", backfilledCallAt({ callStartedAt: 1700000000000 }, NOW), null);
    eq("absent -> ignored", backfilledCallAt({}, NOW), null);
  }),

  tc("BF2", "an old call creates a lead dated when the call happened, with no WhatsApp flow", async () => {
    const stage = await resolveStageBySlug("new");
    ok("the entry stage exists in the local DB", !!stage);
    const t = await prisma.waTemplate.create({
      data: { name: `${TAG.toLowerCase()}_t`, language: "ta", approved: true, params: [], body: "hi" },
    });
    const flow = await prisma.waSequence.create({
      data: {
        name: `${TAG} entry flow`,
        triggerStageId: stage!.id,
        active: true,
        steps: { create: [{ stepOrder: 1, delayMinutes: 0, templateId: t.id, paramMap: {} }] },
      },
    });
    flowId = flow.id;

    const callAt = new Date(Date.now() - 40 * 24 * HOUR);
    const lead = await importIt(payload(callAt.toISOString()));
    eq("createdAt is the call date", lead.createdAt.toISOString(), callAt.toISOString());
    eq("stageEnteredAt is the call date", lead.stageEnteredAt?.toISOString(), callAt.toISOString());
    eq("not enrolled in the entry flow", await prisma.waEnrollment.count({ where: { leadId: lead.id } }), 0);
  }),

  tc("BF3", "a fresh call is unchanged: dated now and enrolled in the entry flow", async () => {
    const before = Date.now();
    const lead = await importIt(payload(new Date(Date.now() - 5 * 60_000).toISOString()));
    ok("createdAt is now", lead.createdAt.getTime() >= before - 1000, lead.createdAt.toISOString());
    eq("enrolled in the entry flow", await prisma.waEnrollment.count({ where: { leadId: lead.id, sequenceId: flowId } }), 1);
  }),

  tc("BF4", "a payload with no call time is unchanged (other sources)", async () => {
    const before = Date.now();
    const body = payload("");
    delete (body as Record<string, unknown>).callStartedAt;
    const lead = await importIt(body);
    ok("createdAt is now", lead.createdAt.getTime() >= before - 1000, lead.createdAt.toISOString());
  }),

  tc("BF5", "one person is one lead however the number is written", async () => {
    const n = `9${Math.floor(Math.random() * 1e9).toString().padStart(9, "0")}`;
    const call = (phoneNumber: string, over: object = {}) =>
      ({ ...payload(new Date().toISOString()), contactKey: `${TAG}-${phoneNumber}`, phoneNumber, ...over });
    const a = await importIt(call(n));
    const b = await importIt(call(`91${n}`));
    const c = await importIt(call(`+91${n}`));
    eq("91-prefixed call lands on the same lead", b.id, a.id);
    eq("+91 form too", c.id, a.id);
    eq("each call counted once", c.callSequence, 3);
    const other = await importIt(call(`8${n.slice(1)}`));
    ok("a different number is a different lead", other.id !== a.id);
    const short = [await importIt(call("12345")), await importIt(call("912345"))];
    ok("short numbers are never matched by phone", short[0].id !== short[1].id);

    await prisma.lead.update({ where: { id: a.id }, data: { convertedAt: new Date() } });
    const again = await importIt(call(`0${n}`));
    ok("a converted customer's new enquiry is a new lead", again.id !== a.id);
  }),

  tc("BF6", "an older call only fills blanks; a newer one updates", async () => {
    const day = (d: number) => new Date(Date.now() - d * 24 * HOUR).toISOString();
    const base = payload(day(30));
    const at = (d: number, over: object) => ({ ...base, callId: randomUUID(), callStartedAt: day(d), ...over });
    await importIt(at(30, { contactName: `${TAG} first` }));
    const newer = await importIt(at(20, { contactName: `${TAG} second` }));
    eq("newer backfilled call renames", newer.customerName, `${TAG} second`);
    const older = await importIt(at(25, { contactName: `${TAG} stale`, place: "Salem" }));
    eq("older call keeps the newer name", older.customerName, `${TAG} second`);
    eq("but fills a blank", older.place, "Salem");
    eq("and the call time stays the newest", (older.extra as { callStartedAt: string }).callStartedAt, (newer.extra as { callStartedAt: string }).callStartedAt);
    eq("every call is counted", older.callSequence, 3);

    // A lead from before call times were sent has none recorded.
    const legacy = payload("");
    delete (legacy as Record<string, unknown>).callStartedAt;
    await importIt(legacy);
    for (const d of [40, 35]) {
      const l = await importIt({ ...legacy, callId: randomUUID(), callStartedAt: day(d), contactName: `${TAG} old ${d}` });
      eq(`legacy lead keeps its name after a ${d}-day-old call`, l.customerName, legacy.contactName);
    }
    const live = await importIt({ ...legacy, callId: randomUUID(), callStartedAt: new Date().toISOString(), contactName: `${TAG} live` });
    eq("a live call still updates it", live.customerName, `${TAG} live`);
  }),

  async () => {
    const leads = await prisma.lead.findMany({ where: { contactKey: { startsWith: TAG } }, select: { id: true } });
    const ids = leads.map((l) => l.id);
    await prisma.waEnrollment.deleteMany({ where: { leadId: { in: ids } } });
    await prisma.waSequence.deleteMany({ where: { name: { startsWith: TAG } } });
    await prisma.waTemplate.deleteMany({ where: { name: { startsWith: TAG.toLowerCase() } } });
    await prisma.leadStageHistory.deleteMany({ where: { leadId: { in: ids } } });
    await prisma.lead.deleteMany({ where: { id: { in: ids } } });
  },
]);
