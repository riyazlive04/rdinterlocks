/**
 * DB-backed suite for the Aura -> RD transcription credits cycle.
 *
 * Exercises the two endpoints Aura calls on every transcribed RD call:
 *   GET  /api/v1/transcription/quota   — pre-flight gate
 *   POST /api/v1/transcription/usage   — per-call debit, idempotent on callId
 *
 * Covers the handshake the sandbox test from Aura's side will walk through:
 *   TX-01  no rate configured                 -> allowed:false, no_rate_configured
 *   TX-02  rate set, empty balance            -> allowed:false, below_minimum
 *   TX-03  topup makes 2h, /quota reports it  -> allowed:true, balanceSeconds=7200
 *   TX-04  POST /usage 287s at 35/hr          -> 200, debits 280p, balance drops
 *   TX-05  POST /usage replay same callId     -> 200, idempotent, same ledgerId, one row
 *   TX-06  POST /usage with no credential     -> 401, no row
 *   TX-07  POST /usage with bad JSON          -> 400 invalid_json
 *   TX-08  POST /usage with seconds > 8h cap  -> 400 invalid_payload, no row
 *   TX-09  POST /usage overdraws the balance  -> 200, overdrawn:true, still written
 *
 * SAFETY: refuses to run against anything but a local DB unless
 *   E2E_ALLOW_REMOTE_DB=yes is set. Same guard as run-aura-webhook.ts.
 */

import { randomUUID } from "crypto";
import { NextRequest } from "next/server";
import { tc, eq, ok, run } from "./harness";

// Env must be set before the first request — handlers read it lazily per
// request, so ordering vs. imports doesn't matter, but keep it tidy.
const KEY = "e2e-aura-key-" + randomUUID().slice(0, 12);
process.env.INTEGRATION_API_KEYS = `aura-e2e:${KEY}`;
// Rate limits are shared module state. Run-time counters for the e2e IP
// persist across tests, so raise the ceiling to keep the suite deterministic.
process.env.TRANSCRIPTION_RATE_LIMIT_PER_MINUTE = "100000";
process.env.TRANSCRIPTION_RATE_LIMIT_IP_PER_MINUTE = "100000";

import { prisma } from "@/lib/db";
import { GET as quotaGET } from "@/app/api/v1/transcription/quota/route";
import { POST as usagePOST } from "@/app/api/v1/transcription/usage/route";

// ───────────────────────────── guard rails ───────────────────────────────

const url = process.env.DATABASE_URL ?? "";
const isLocal = /@(localhost|127\.0\.0\.1|host\.docker\.internal)[:/]/.test(url);
if (!isLocal && process.env.E2E_ALLOW_REMOTE_DB !== "yes") {
  console.error(
    "REFUSING TO RUN: DATABASE_URL is not local.\n" +
      `  got: ${url.replace(/:[^:@/]*@/, ":***@") || "(unset)"}\n` +
      "This suite writes and deletes rows. Point it at a throwaway database,\n" +
      "or set E2E_ALLOW_REMOTE_DB=yes if you really mean to."
  );
  process.exit(2);
}

// ─────────────────────────────── helpers ─────────────────────────────────

const CALL_PREFIX = "e2e_tx_";
const RATE_NOTE = "e2e_tx_rate";
const TOPUP_NOTE_PREFIX = "e2e_tx_topup_";
const BEARER = `Bearer ${KEY}`;

async function cleanup() {
  // Remove only rows this suite created. Never touch other ledger entries,
  // in case someone points this at a shared dev DB by accident.
  await prisma.creditLedger.deleteMany({
    where: {
      OR: [
        { callId: { startsWith: CALL_PREFIX } },
        { note: { startsWith: TOPUP_NOTE_PREFIX } },
      ],
    },
  });
  await prisma.transcriptionRate.deleteMany({ where: { note: RATE_NOTE } });
}

async function setEnabled(transcriptionEnabled: boolean) {
  await prisma.settings.upsert({
    where: { id: "default" },
    update: { transcriptionEnabled },
    create: { id: "default", transcriptionEnabled },
  });
}

async function setRate(paisePerHour: number) {
  // getActiveRate() picks the most recent effectiveAt row, so a new one
  // supersedes whatever existed. Sleep 2ms so two consecutive setRate calls
  // in the same test tick order deterministically.
  await new Promise((r) => setTimeout(r, 2));
  await prisma.transcriptionRate.create({
    data: { paisePerHour, note: RATE_NOTE },
  });
}

async function topUp(paise: number) {
  await prisma.creditLedger.create({
    data: { kind: "topup", paise, note: TOPUP_NOTE_PREFIX + randomUUID().slice(0, 8) },
  });
}

async function getQuota(authHeader?: string) {
  const req = new NextRequest("http://localhost:3000/api/v1/transcription/quota", {
    method: "GET",
    headers: authHeader ? { authorization: authHeader } : {},
  });
  const res = await quotaGET(req);
  return { status: res.status, json: (await res.json()) as Record<string, unknown> };
}

async function postUsage(body: string, authHeader?: string) {
  const req = new NextRequest("http://localhost:3000/api/v1/transcription/usage", {
    method: "POST",
    body,
    headers: {
      "content-type": "application/json",
      ...(authHeader ? { authorization: authHeader } : {}),
    },
  });
  const res = await usagePOST(req);
  return { status: res.status, json: (await res.json()) as Record<string, unknown> };
}

// ─────────────────────────────── cases ───────────────────────────────────

const cases = [
  tc("TX-01", "GET /quota with no rate configured returns allowed:false, no_rate_configured", async () => {
    await cleanup();
    const r = await getQuota(BEARER);
    eq("status", r.status, 200);
    eq("allowed", r.json.allowed, false);
    eq("reason", r.json.reason, "no_rate_configured");
    eq("balanceSeconds", r.json.balanceSeconds, 0);
    eq("minimumSeconds", r.json.minimumSeconds, 300);
  }),

  tc("TX-10", "GET /quota with transcription switched off denies with transcription_off despite a 2-hour balance", async () => {
    await cleanup();
    await setRate(3500);
    await topUp(7000);
    await setEnabled(false);
    try {
      const r = await getQuota(BEARER);
      eq("status", r.status, 200);
      eq("allowed", r.json.allowed, false);
      eq("reason", r.json.reason, "transcription_off");
      eq("balanceSeconds", r.json.balanceSeconds, 0);
    } finally {
      await setEnabled(true);
    }
  }),

  tc("TX-11", "GET /quota after switching transcription back on allows again", async () => {
    await cleanup();
    await setRate(3500);
    await topUp(7000);
    await setEnabled(false);
    await setEnabled(true);
    const r = await getQuota(BEARER);
    eq("allowed", r.json.allowed, true);
    eq("balanceSeconds", r.json.balanceSeconds, 7200);
  }),

  tc("TX-02", "GET /quota with rate but empty balance returns allowed:false, below_minimum", async () => {
    await cleanup();
    await setRate(3500);
    const r = await getQuota(BEARER);
    eq("status", r.status, 200);
    eq("allowed", r.json.allowed, false);
    eq("reason", r.json.reason, "below_minimum");
    eq("ratePaisePerHour", r.json.ratePaisePerHour, 3500);
    eq("balanceSeconds", r.json.balanceSeconds, 0);
  }),

  tc("TX-03", "GET /quota after a 2-hour topup at 35/hr reports balanceSeconds=7200 and allowed:true", async () => {
    await cleanup();
    await setRate(3500);
    await topUp(7000); // ₹70 = 2 hours at ₹35/hr
    const r = await getQuota(BEARER);
    eq("status", r.status, 200);
    eq("balancePaise", r.json.balancePaise, 7000);
    eq("balanceSeconds", r.json.balanceSeconds, 7200);
    eq("allowed", r.json.allowed, true);
  }),

  tc("TX-04", "POST /usage for 287s at 35/hr debits 280 paise and balance drops accordingly", async () => {
    await cleanup();
    await setRate(3500);
    await topUp(7000);
    const callId = CALL_PREFIX + randomUUID().slice(0, 8);
    const r = await postUsage(JSON.stringify({ callId, seconds: 287 }), BEARER);
    eq("status", r.status, 200);
    eq("costPaise", r.json.costPaise, 280);
    eq("newBalancePaise", r.json.newBalancePaise, 7000 - 280);
    eq("overdrawn", r.json.overdrawn, false);
    eq("idempotent", r.json.idempotent, false);
    ok("ledgerId returned", typeof r.json.ledgerId === "string");
    const row = await prisma.creditLedger.findUnique({ where: { callId } });
    eq("row paise is -280", row?.paise, -280);
    eq("row seconds", row?.seconds, 287);
    eq("row kind", row?.kind, "usage");
  }),

  tc("TX-05", "POST /usage replay with the same callId returns the same ledgerId, one row only", async () => {
    await cleanup();
    await setRate(3500);
    await topUp(7000);
    const callId = CALL_PREFIX + randomUUID().slice(0, 8);
    const body = JSON.stringify({ callId, seconds: 100 });
    const first = await postUsage(body, BEARER);
    eq("first status", first.status, 200);
    const firstId = first.json.ledgerId;
    const again = await postUsage(body, BEARER);
    eq("replay status", again.status, 200);
    eq("same ledgerId", again.json.ledgerId, firstId);
    eq("idempotent flag", again.json.idempotent, true);
    const rows = await prisma.creditLedger.findMany({ where: { callId } });
    eq("exactly one row for this callId", rows.length, 1);
  }),

  tc("TX-06", "POST /usage with no credential returns 401 and writes nothing", async () => {
    await cleanup();
    await setRate(3500);
    const callId = CALL_PREFIX + randomUUID().slice(0, 8);
    const r = await postUsage(JSON.stringify({ callId, seconds: 60 }));
    eq("status", r.status, 401);
    const row = await prisma.creditLedger.findUnique({ where: { callId } });
    ok("no row written", row === null);
  }),

  tc("TX-07", "POST /usage with malformed JSON returns 400 invalid_json", async () => {
    const r = await postUsage("{not json", BEARER);
    eq("status", r.status, 400);
    const e = r.json.error as { code?: string };
    eq("code", e?.code, "invalid_json");
  }),

  tc("TX-08", "POST /usage with seconds over the 8-hour sanity cap returns 400, no row", async () => {
    await setRate(3500);
    const callId = CALL_PREFIX + randomUUID().slice(0, 8);
    const r = await postUsage(
      JSON.stringify({ callId, seconds: 8 * 3600 + 1 }),
      BEARER
    );
    eq("status", r.status, 400);
    const row = await prisma.creditLedger.findUnique({ where: { callId } });
    ok("no row written", row === null);
  }),

  tc("TX-09", "POST /usage that overdraws the balance still 200s with overdrawn:true (hard stop lives in /quota)", async () => {
    await cleanup();
    await setRate(3500);
    await topUp(100); // ₹1 — about one minute of credit
    const callId = CALL_PREFIX + randomUUID().slice(0, 8);
    // 3600s at 3500 paise/hr = 3500p; balance is 100p, so this overdraws.
    const r = await postUsage(JSON.stringify({ callId, seconds: 3600 }), BEARER);
    eq("status", r.status, 200);
    eq("costPaise", r.json.costPaise, 3500);
    eq("overdrawn", r.json.overdrawn, true);
    eq("newBalancePaise", r.json.newBalancePaise, 100 - 3500);
    const row = await prisma.creditLedger.findUnique({ where: { callId } });
    eq("row still written", row?.paise, -3500);
  }),
];

(async () => {
  try {
    await run("transcription quota & usage", cases);
  } finally {
    await cleanup();
    await prisma.$disconnect();
  }
})();
