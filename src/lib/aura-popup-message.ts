// Turns Auratel's popup postMessage into the /credits URL to show, or null to ignore.
// Client-safe (no node imports). The message is informational; credit comes via webhook.
export function auraPopupTarget(
  origin: string,
  data: unknown,
  auraOrigin: string | null
): string | null {
  if (!auraOrigin || origin !== auraOrigin) return null;
  const d = data as { source?: unknown; status?: unknown; paymentId?: unknown; amount?: unknown } | null;
  if (!d || typeof d !== "object" || d.source !== "auratel-payment") return null;
  if (d.status === "cancelled") return "/credits?status=cancelled";
  if (d.status !== "paid" || typeof d.paymentId !== "string" || !/^pay_\w+$/.test(d.paymentId)) {
    return null;
  }
  const q = new URLSearchParams({ paymentId: d.paymentId });
  const amount = String(d.amount ?? "");
  if (/^\d+(\.\d+)?$/.test(amount)) q.set("amount", amount);
  return `/credits?${q}`;
}
