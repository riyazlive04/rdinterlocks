/**
 * DB-backed suite for the Aura -> RD credit webhook.
 *
 * Exercises POST /api/v1/payments/aura/credit against a real Postgres:
 *   - good signature + body         -> 200, ledger row written
 *   - wrong signature               -> 400 bad_signature, NO row written
 *   - missing paymentId / paise     -> 400 invalid_payload
 *   - replay of a captured payment  -> 200 idempotent, same ledgerId
 *   - secret not configured         -> 503 not_configured
 *
 * SAFETY: refuses to run against anything but a local DB unless
 * E2E_ALLOW_REMOTE_DB=yes is set. Same guard as run-db.ts.
 */

import { createHmac, randomUUID } from "crypto";
import { NextRequest } from "next/server";
import { tc, eq, ok, run } from "./harness";
import { prisma } from "@/lib/db";
import { getActiveRate } from "@/lib/transcription-credits";
import { POST as creditPOST } from "@/app/api/v1/payments/aura/credit/route";
import { POST as ratePOST } from "@/app/api/v1/transcription/rate/route";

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

const SECRET = "e2e-aura-webhook-secret-" + randomUUID().slice(0, 8);
process.env.AURA_PAYMENT_WEBHOOK_SECRET = SECRET;

const TAG_PREFIX = "pay_E2E_";

// Rate rows carry no test tag (the route writes a fixed note), so delete by id.
const createdRateIds: string[] = [];

async function cleanup() {
  await prisma.creditLedger.deleteMany({
    where: { externalRef: { startsWith: TAG_PREFIX } },
  });
  await prisma.transcriptionRate.deleteMany({ where: { id: { in: createdRateIds } } });
}

async function postRate(payload: unknown, secret: string = SECRET) {
  const body = JSON.stringify(payload);
  const req = new NextRequest("http://localhost:3000/api/v1/transcription/rate", {
    method: "POST",
    body,
    headers: { "content-type": "application/json", "x-aura-signature": sign(body, secret) },
  });
  const res = await ratePOST(req);
  const json = (await res.json()) as Record<string, unknown>;
  if (res.status === 200 && json.idempotent === false) createdRateIds.push(json.rateId as string);
  return { status: res.status, json };
}

const isoAgo = (ms: number) => new Date(Date.now() - ms).toISOString();

function sign(body: string, secret: string = SECRET): string {
  return createHmac("sha256", secret).update(body).digest("hex");
}

async function postCredit(body: string, sig: string) {
  const req = new NextRequest("http://localhost:3000/api/v1/payments/aura/credit", {
    method: "POST",
    body,
    headers: { "content-type": "application/json", "x-aura-signature": sig },
  });
  const res = await creditPOST(req);
  const json = (await res.json()) as Record<string, unknown>;
  return { status: res.status, json };
}

// ─────────────────────────────── cases ───────────────────────────────────

const cases = [
  tc("AURA-CREDIT-01", "Good signature + body writes a topup row", async () => {
    await cleanup();
    const paymentId = TAG_PREFIX + randomUUID().slice(0, 8);
    const body = JSON.stringify({ paymentId, paise: 123400 });
    const r = await postCredit(body, sign(body));
    eq("status", r.status, 200);
    eq("ok", r.json.ok, true);
    ok("ledgerId returned", typeof r.json.ledgerId === "string");
    const row = await prisma.creditLedger.findUnique({ where: { externalRef: paymentId } });
    ok("row exists", row !== null);
    eq("paise matches", row?.paise, 123400);
    eq("kind is topup", row?.kind, "topup");
  }),

  tc("AURA-CREDIT-02", "Wrong signature is rejected 400 and writes nothing", async () => {
    await cleanup();
    const paymentId = TAG_PREFIX + randomUUID().slice(0, 8);
    const body = JSON.stringify({ paymentId, paise: 100 });
    const r = await postCredit(body, sign(body, "attacker-secret"));
    eq("status", r.status, 400);
    const row = await prisma.creditLedger.findUnique({ where: { externalRef: paymentId } });
    ok("no row written", row === null);
  }),

  tc("AURA-CREDIT-03", "Missing paymentId is 400", async () => {
    const body = JSON.stringify({ paise: 100 });
    const r = await postCredit(body, sign(body));
    eq("status", r.status, 400);
  }),

  tc("AURA-CREDIT-04", "Negative paise is 400", async () => {
    const paymentId = TAG_PREFIX + randomUUID().slice(0, 8);
    const body = JSON.stringify({ paymentId, paise: -100 });
    const r = await postCredit(body, sign(body));
    eq("status", r.status, 400);
  }),

  tc("AURA-CREDIT-05", "Replay of a captured payment is idempotent — one row, same ledgerId", async () => {
    await cleanup();
    const paymentId = TAG_PREFIX + randomUUID().slice(0, 8);
    const body = JSON.stringify({ paymentId, paise: 50000 });
    const sig = sign(body);
    const first = await postCredit(body, sig);
    eq("first status", first.status, 200);
    const firstId = first.json.ledgerId;
    const again = await postCredit(body, sig);
    eq("replay status", again.status, 200);
    eq("same ledgerId", again.json.ledgerId, firstId);
    eq("idempotent flag", again.json.idempotent, true);
    const rows = await prisma.creditLedger.findMany({ where: { externalRef: paymentId } });
    eq("exactly one row for this paymentId", rows.length, 1);
    eq("still 50000 paise", rows[0]?.paise, 50000);
  }),

  tc("AURA-CREDIT-06", "Missing webhook secret returns 503 not_configured", async () => {
    const saved = process.env.AURA_PAYMENT_WEBHOOK_SECRET;
    delete process.env.AURA_PAYMENT_WEBHOOK_SECRET;
    try {
      const body = JSON.stringify({ paymentId: TAG_PREFIX + "x", paise: 100 });
      const r = await postCredit(body, "any");
      eq("status", r.status, 503);
    } finally {
      process.env.AURA_PAYMENT_WEBHOOK_SECRET = saved;
    }
  }),

  tc("AURA-RATE-01", "Signed rate is stored with Aura's `at` and becomes the active rate", async () => {
    const at = isoAgo(1000);
    const r = await postRate({ paisePerHour: 3611, at });
    eq("status", r.status, 200);
    eq("idempotent", r.json.idempotent, false);
    eq("effectiveAt echoes at", r.json.effectiveAt, at);
    const active = await getActiveRate();
    eq("active rate is the new one", active?.paisePerHour, 3611);
  }),

  tc("AURA-RATE-02", "Wrong signature is 400 and writes no rate", async () => {
    const before = await prisma.transcriptionRate.count();
    const r = await postRate({ paisePerHour: 3622, at: isoAgo(0) }, "attacker-secret");
    eq("status", r.status, 400);
    eq("code", (r.json.error as { code?: string })?.code, "bad_signature");
    eq("no new row", await prisma.transcriptionRate.count(), before);
  }),

  tc("AURA-RATE-03", "Non-integer, zero and over-cap paisePerHour are 400", async () => {
    for (const paisePerHour of [3500.5, 0, -1, 100_001, "3500"]) {
      const r = await postRate({ paisePerHour, at: isoAgo(0) });
      eq(`status for ${JSON.stringify(paisePerHour)}`, r.status, 400);
    }
  }),

  tc("AURA-RATE-04", "`at` outside the 5-minute window or missing is 400 (replay guard)", async () => {
    eq("10 min old", (await postRate({ paisePerHour: 3633, at: isoAgo(10 * 60_000) })).status, 400);
    eq("10 min ahead", (await postRate({ paisePerHour: 3633, at: isoAgo(-10 * 60_000) })).status, 400);
    eq("missing", (await postRate({ paisePerHour: 3633 })).status, 400);
  }),

  tc("AURA-RATE-05", "Re-posting the current price is idempotent — no new row", async () => {
    const first = await postRate({ paisePerHour: 3644, at: isoAgo(0) });
    eq("first status", first.status, 200);
    const before = await prisma.transcriptionRate.count();
    const again = await postRate({ paisePerHour: 3644, at: isoAgo(0) });
    eq("replay status", again.status, 200);
    eq("idempotent", again.json.idempotent, true);
    eq("same rateId", again.json.rateId, first.json.rateId);
    eq("no new row", await prisma.transcriptionRate.count(), before);
  }),

  tc("AURA-RATE-06", "A request older than the latest rate is 409 stale_rate (no rollback)", async () => {
    const newer = await postRate({ paisePerHour: 3655, at: isoAgo(0) });
    eq("newer status", newer.status, 200);
    const older = await postRate({ paisePerHour: 3500, at: isoAgo(60_000) });
    eq("older status", older.status, 409);
    eq("code", (older.json.error as { code?: string })?.code, "stale_rate");
    eq("active rate unchanged", (await getActiveRate())?.paisePerHour, 3655);
  }),

  tc("AURA-RATE-07", "Missing webhook secret returns 503 not_configured", async () => {
    const saved = process.env.AURA_PAYMENT_WEBHOOK_SECRET;
    delete process.env.AURA_PAYMENT_WEBHOOK_SECRET;
    try {
      eq("status", (await postRate({ paisePerHour: 3666, at: isoAgo(0) })).status, 503);
    } finally {
      process.env.AURA_PAYMENT_WEBHOOK_SECRET = saved;
    }
  }),
];

(async () => {
  try {
    await run("aura credit webhook", cases);
  } finally {
    await cleanup();
    await prisma.$disconnect();
  }
})();
