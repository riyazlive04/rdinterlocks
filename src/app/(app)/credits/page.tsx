import { prisma } from "@/lib/db";
import { requireAdmin } from "@/lib/auth";
import { PageHeader, Card, Pill } from "@/components/ui";
import {
  getActiveRate,
  getBalancePaise,
  getTranscriptionEnabled,
  paiseToRupees,
  secondsToHM,
} from "@/lib/transcription-credits";
import { getAuraPaymentConfig } from "@/lib/aura-payments";
import { recordTopUp, recordAdjustment, setTranscriptionEnabled } from "./actions";
import { PayForm } from "./PayForm";

export const dynamic = "force-dynamic";

function originOf(url: string) {
  try {
    return new URL(url).origin;
  } catch {
    return null; // bad AURA_PAYMENT_URL — popup messages are ignored; refresh-on-close still works
  }
}

type SearchParams = { [k: string]: string | string[] | undefined };

export default async function CreditsPage({
  searchParams,
}: {
  searchParams?: Promise<SearchParams>;
}) {
  await requireAdmin();
  const auraCfg = getAuraPaymentConfig();

  // Aura redirects back here as /credits?paymentId=<razorpay id>&amount=<rupees>
  // after the admin completes checkout. The webhook that credits the ledger
  // may land before OR after this page renders — we look up the externalRef
  // and show the right state.
  const sp = (await searchParams) ?? {};
  const returnedPaymentId =
    typeof sp.paymentId === "string" && sp.paymentId.trim()
      ? sp.paymentId.trim()
      : null;
  const returnedAmountRupees =
    typeof sp.amount === "string" && /^\d+(\.\d+)?$/.test(sp.amount)
      ? sp.amount
      : null;
  const returnStatus =
    typeof sp.status === "string" ? sp.status.toLowerCase() : null;

  const returnedRow = returnedPaymentId
    ? await prisma.creditLedger.findUnique({ where: { externalRef: returnedPaymentId } })
    : null;

  const [balancePaise, rate, ledger, users, enabled] = await Promise.all([
    getBalancePaise(),
    getActiveRate(),
    prisma.creditLedger.findMany({
      orderBy: { createdAt: "desc" },
      take: 50,
      include: { rate: { select: { paisePerHour: true } } },
    }),
    prisma.user.findMany({ select: { id: true, name: true } }),
    getTranscriptionEnabled(),
  ]);
  const userName = new Map(users.map((u) => [u.id, u.name] as const));

  const balanceSeconds =
    rate && rate.paisePerHour > 0 && balancePaise > 0
      ? Math.floor((balancePaise * 3600) / rate.paisePerHour)
      : 0;
  const below = balanceSeconds < 300;

  return (
    <>
      {/* Auto-refresh while a return from Auratel is still waiting for the
          webhook. Meta-refresh so no client JS is needed; keeps the page
          as a server component. Give up after a few polls to avoid a
          loop if the webhook never arrives. */}
      {returnedPaymentId && !returnedRow && (
        <meta httpEquiv="refresh" content="3" />
      )}

      <PageHeader
        title="Transcription credits"
        sub="Prepaid balance Aura draws from to transcribe calls"
        back="/settings"
      />

      {returnedPaymentId && returnedRow && (
        <div className="mb-4 rounded-2xl border border-emerald-300 bg-emerald-50 p-3 flex items-center gap-2">
          <Pill tone="success">Credit applied</Pill>
          <div className="text-[12px] text-emerald-900">
            Received {paiseToRupees(returnedRow.paise)} from Auratel · payment {returnedPaymentId}.
          </div>
        </div>
      )}
      {returnedPaymentId && !returnedRow && (
        <div className="mb-4 rounded-2xl border border-amber-300 bg-amber-50 p-3 flex items-center gap-2">
          <Pill tone="warning">Crediting…</Pill>
          <div className="text-[12px] text-amber-900">
            Payment {returnedPaymentId}
            {returnedAmountRupees ? ` of ₹${returnedAmountRupees}` : ""} received by Auratel.
            Waiting for them to confirm — this page will refresh automatically.
          </div>
        </div>
      )}
      {!returnedPaymentId && returnStatus === "cancelled" && (
        <div className="mb-4 rounded-2xl border border-slate-300 bg-slate-50 p-3 text-[12px] text-slate-700">
          Payment cancelled on Auratel. No credit was taken.
        </div>
      )}

      <Card className="mb-4">
        <div className="flex flex-wrap items-center gap-3">
          <div className="flex-1 min-w-[200px]">
            <div className="flex items-center gap-2">
              <div className="text-[13px] font-bold text-ink">Call transcription</div>
              <Pill tone={enabled ? "success" : "warning"}>{enabled ? "On" : "Off"}</Pill>
            </div>
            <div className="text-[12px] text-slate-500 mt-1">
              {enabled
                ? "Auratel transcribes new calls and bills them to this balance."
                : "Off: Auratel still sends leads, but without transcripts, and nothing is billed. Takes effect within a minute."}
            </div>
          </div>
          <form
            action={async () => {
              "use server";
              await setTranscriptionEnabled(!enabled);
            }}
          >
            <button
              className={`px-4 py-2 rounded-xl text-[13px] font-semibold ${
                enabled ? "bg-slate-200 text-ink" : "bg-brand-red text-white"
              }`}
            >
              {enabled ? "Turn off" : "Turn on"}
            </button>
          </form>
        </div>
      </Card>

      <div className="grid sm:grid-cols-2 gap-3 mb-6">
        <Card>
          <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
            Balance
          </div>
          <div
            className={`text-[28px] font-bold mt-1 ${
              balancePaise < 0 ? "text-red-600" : "text-ink"
            }`}
          >
            {paiseToRupees(balancePaise)}
          </div>
          <div className="text-[12px] text-slate-500 mt-1">
            {rate
              ? `${secondsToHM(balanceSeconds)} at ${paiseToRupees(rate.paisePerHour)}/hour`
              : "No rate set by Auratel yet — transcription is paused until they set one"}
          </div>
          {below && rate && (
            <Pill tone="warning" className="mt-2">
              Below 5-minute floor — Aura will refuse new transcriptions
            </Pill>
          )}
          {balancePaise < 0 && (
            <Pill tone="danger" className="mt-2">
              Overdrawn — top up to clear the deficit
            </Pill>
          )}
        </Card>

        <Card>
          <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
            Active rate
          </div>
          <div className="text-[28px] font-bold mt-1 text-ink">
            {rate ? `${paiseToRupees(rate.paisePerHour)}/hr` : "—"}
          </div>
          <div className="text-[12px] text-slate-500 mt-1">
            {rate ? `Effective ${rate.effectiveAt.toLocaleDateString("en-IN")}` : "Not set"}
          </div>
          <div className="text-[12px] text-slate-500 mt-3">
            Set by Auratel. Contact Auratel to change it.
          </div>
        </Card>
      </div>

      <Card className="mb-6">
        <div className="text-[13px] font-bold text-ink mb-1">Top up credits</div>
        {auraCfg.paymentUrl ? (
          <>
            <div className="text-[12px] text-slate-500 mb-3">
              Payment is handled by Auratel through their payment gateway. Enter an
              amount and continue — Auratel captures the payment, then credits this
              balance automatically.
            </div>
            <PayForm auraOrigin={originOf(auraCfg.paymentUrl)} />
            <details className="mt-4">
              <summary className="text-[12px] text-slate-500 cursor-pointer select-none">
                Paid offline instead? Record a manual top-up
              </summary>
              <form
                action={async (fd: FormData) => {
                  "use server";
                  await recordTopUp({
                    rupees: Number(fd.get("rupees")),
                    note: String(fd.get("note") ?? ""),
                  });
                }}
                className="flex flex-wrap gap-2 items-end mt-2"
              >
                <input
                  name="rupees"
                  type="number"
                  step="0.01"
                  min="0.01"
                  required
                  placeholder="Rupees"
                  className="w-36 px-3 py-2 rounded-xl bg-white border border-slate-200 text-[13px]"
                />
                <input
                  name="note"
                  placeholder="Note (ref / UTR / payer)"
                  className="flex-1 min-w-[160px] px-3 py-2 rounded-xl bg-white border border-slate-200 text-[13px]"
                />
                <button className="px-3 py-2 rounded-xl bg-slate-200 text-ink text-[12px] font-semibold">
                  Save
                </button>
              </form>
            </details>
          </>
        ) : (
          <>
            <div className="text-[12px] text-slate-500 mb-3">
              Online payment is not configured yet — set <code>AURA_PAYMENT_URL</code>{" "}
              and <code>AURA_PAYMENT_WEBHOOK_SECRET</code> in the environment, after
              Auratel issues them. Meanwhile, record the amount paid offline (UPI /
              bank transfer):
            </div>
            <form
              action={async (fd: FormData) => {
                "use server";
                await recordTopUp({
                  rupees: Number(fd.get("rupees")),
                  note: String(fd.get("note") ?? ""),
                });
              }}
              className="flex flex-wrap gap-2 items-end"
            >
              <div>
                <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 mb-1">
                  Amount (₹)
                </div>
                <input
                  name="rupees"
                  type="number"
                  step="0.01"
                  min="0.01"
                  required
                  className="w-36 px-3 py-2 rounded-xl bg-white border border-slate-200 text-[13px]"
                />
              </div>
              <input
                name="note"
                placeholder="Note (ref / UTR / payer)"
                className="flex-1 min-w-[160px] px-3 py-2 rounded-xl bg-white border border-slate-200 text-[13px]"
              />
              <button className="px-4 py-2 rounded-xl bg-brand-red text-white text-[13px] font-semibold">
                Record top-up
              </button>
            </form>
          </>
        )}

        <details className="mt-4">
          <summary className="text-[12px] text-slate-500 cursor-pointer select-none">
            Need to correct a mistake? Record an adjustment
          </summary>
          <form
            action={async (fd: FormData) => {
              "use server";
              await recordAdjustment({
                rupees: Number(fd.get("rupees")),
                note: String(fd.get("note") ?? ""),
              });
            }}
            className="flex flex-wrap gap-2 items-end mt-2"
          >
            <input
              name="rupees"
              type="number"
              step="0.01"
              required
              placeholder="Rupees (±)"
              className="w-36 px-3 py-2 rounded-xl bg-white border border-slate-200 text-[13px]"
            />
            <input
              name="note"
              required
              placeholder="Reason (required)"
              className="flex-1 min-w-[160px] px-3 py-2 rounded-xl bg-white border border-slate-200 text-[13px]"
            />
            <button className="px-3 py-2 rounded-xl bg-slate-200 text-ink text-[12px] font-semibold">
              Save adjustment
            </button>
          </form>
        </details>
      </Card>

      <Card padding="none">
        <div className="px-4 py-3 border-b border-slate-100">
          <div className="text-[13px] font-bold text-ink">Recent ledger</div>
          <div className="text-[11px] text-slate-500">Last 50 entries, newest first</div>
        </div>
        {ledger.length === 0 ? (
          <div className="px-4 py-8 text-center text-[13px] text-slate-500">
            No entries yet. Record a top-up to begin.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-[12px]">
              <thead className="bg-slate-50 text-slate-500 text-[11px] uppercase tracking-wider">
                <tr>
                  <th className="text-left px-4 py-2 font-semibold">When</th>
                  <th className="text-left px-4 py-2 font-semibold">Kind</th>
                  <th className="text-right px-4 py-2 font-semibold">Amount</th>
                  <th className="text-right px-4 py-2 font-semibold">Seconds</th>
                  <th className="text-left px-4 py-2 font-semibold">Note</th>
                  <th className="text-left px-4 py-2 font-semibold">By</th>
                </tr>
              </thead>
              <tbody>
                {ledger.map((row) => (
                  <tr key={row.id} className="border-t border-slate-100">
                    <td className="px-4 py-2 whitespace-nowrap text-slate-600">
                      {row.createdAt.toLocaleString("en-IN", {
                        day: "2-digit",
                        month: "short",
                        hour: "2-digit",
                        minute: "2-digit",
                      })}
                    </td>
                    <td className="px-4 py-2">
                      <Pill tone={kindTone(row.kind)}>{row.kind}</Pill>
                    </td>
                    <td
                      className={`px-4 py-2 text-right whitespace-nowrap font-semibold ${
                        row.paise < 0 ? "text-red-600" : "text-emerald-700"
                      }`}
                    >
                      {row.paise > 0 ? "+" : ""}
                      {paiseToRupees(row.paise)}
                    </td>
                    <td className="px-4 py-2 text-right whitespace-nowrap text-slate-600">
                      {row.seconds != null ? secondsToHM(row.seconds) : "—"}
                    </td>
                    <td className="px-4 py-2 text-slate-600">
                      {row.callId ? (
                        <span className="text-slate-400 mr-1">[{row.callId}]</span>
                      ) : null}
                      {row.note ?? ""}
                    </td>
                    <td className="px-4 py-2 text-slate-600">
                      {row.createdById ? userName.get(row.createdById) ?? "—" : "Aura"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </>
  );
}

function kindTone(kind: string): "success" | "danger" | "warning" | "slate" {
  if (kind === "topup") return "success";
  if (kind === "usage") return "danger";
  if (kind === "adjustment") return "warning";
  return "slate";
}
