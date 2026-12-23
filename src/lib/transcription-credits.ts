import { Prisma } from "@prisma/client";
import { prisma } from "./db";

// Transcription credits: the money side of the Aura integration.
//
// All math is in paise (integers). Rupees are a display concern only.
// The "balance" is SUM(paise) over CreditLedger — never cached. See the
// schema comment on CreditLedger for why.
//
// Spec: build-docs/features/transcription-credits.md

export const LEDGER_KINDS = ["topup", "usage", "adjustment", "refund"] as const;
export type LedgerKind = (typeof LEDGER_KINDS)[number];

/** Default floor Aura uses: refuse to transcribe if fewer than 5 min remain. */
export const MIN_SECONDS_FLOOR = 300;

export function costPaiseForSeconds(seconds: number, paisePerHour: number): number {
  // ceil so a 1-second call is never free. Cost is tiny but non-zero.
  return Math.ceil((seconds * paisePerHour) / 3600);
}

export function paiseToRupees(p: number): string {
  const sign = p < 0 ? "-" : "";
  const abs = Math.abs(p);
  const rupees = Math.floor(abs / 100);
  const paise = abs % 100;
  return `${sign}₹${rupees.toLocaleString("en-IN")}.${paise.toString().padStart(2, "0")}`;
}

export function secondsToHM(s: number): string {
  const abs = Math.max(0, Math.floor(s));
  const h = Math.floor(abs / 3600);
  const m = Math.floor((abs % 3600) / 60);
  if (h === 0) return `${m}m`;
  return `${h}h ${m.toString().padStart(2, "0")}m`;
}

/** Current balance in paise. SUM over the ledger. */
export async function getBalancePaise(): Promise<number> {
  const agg = await prisma.creditLedger.aggregate({ _sum: { paise: true } });
  return agg._sum.paise ?? 0;
}

/** Admin's on/off switch for transcription. No Settings row yet means on. */
export async function getTranscriptionEnabled(): Promise<boolean> {
  const s = await prisma.settings.findUnique({
    where: { id: "default" },
    select: { transcriptionEnabled: true },
  });
  return s?.transcriptionEnabled ?? true;
}

/** Rate row active at `at` (default now). Returns null if nothing is configured. */
export async function getActiveRate(at: Date = new Date()) {
  return prisma.transcriptionRate.findFirst({
    where: { effectiveAt: { lte: at } },
    orderBy: { effectiveAt: "desc" },
  });
}

/** Remaining seconds at the active rate. Returns 0 if no rate is configured. */
export async function getBalanceSeconds(): Promise<number> {
  const [balance, rate] = await Promise.all([getBalancePaise(), getActiveRate()]);
  if (!rate || rate.paisePerHour <= 0) return 0;
  if (balance <= 0) return 0;
  return Math.floor((balance * 3600) / rate.paisePerHour);
}

// ─── Audit log for /api/v1/transcription/* ────────────────────────────

export type AuditOutcome =
  | "ok"
  | "rejected"
  | "unauthorized"
  | "throttled"
  | "error"
  | "idempotent";

/**
 * One row per inbound request. Mirrors `recordImport` in lib/leads-import.ts.
 * Never throws — an audit write that fails must not turn a legitimate
 * reply into a 500. Payload is kept only on rejections/errors so the table
 * does not grow with every successful quota poll.
 */
export async function recordTranscriptionAudit(row: {
  kind: "quota" | "usage";
  outcome: AuditOutcome;
  statusCode: number;
  apiKeyLabel?: string;
  requestId: string;
  callId?: string | null;
  message?: string;
  payload?: unknown;
}): Promise<void> {
  try {
    const keepPayload =
      row.payload != null && (row.outcome === "rejected" || row.outcome === "error");
    await prisma.transcriptionAudit.create({
      data: {
        kind: row.kind,
        outcome: row.outcome,
        statusCode: row.statusCode,
        apiKeyLabel: row.apiKeyLabel ?? "",
        requestId: row.requestId,
        callId: row.callId ?? null,
        message: row.message ?? "",
        payload: keepPayload ? (row.payload as Prisma.InputJsonValue) : Prisma.JsonNull,
      },
    });
  } catch (err) {
    // Audit must never block the response path.
    console.error(`[transcription/audit] ${row.requestId} failed`, err);
  }
}
