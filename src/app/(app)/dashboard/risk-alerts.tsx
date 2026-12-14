"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import type { RiskAlert } from "@/lib/alerts";

// "High risk" panel on the owner's dashboard, plus a popup the first time the
// dashboard opens with alerts. Dismissing hides the popup for this browser
// session until the set of alerts changes; the panel always stays.
export function RiskAlerts({ alerts }: { alerts: RiskAlert[] }) {
  const signature = alerts.map((a) => a.key).sort().join("|");
  const [open, setOpen] = useState(false);
  const closeRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!alerts.length) return;
    let seen = "";
    try {
      seen = sessionStorage.getItem("rd-risk-alerts-seen") ?? "";
    } catch {}
    if (seen !== signature) setOpen(true);
  }, [alerts.length, signature]);

  useEffect(() => {
    if (!open) return;
    closeRef.current?.focus();
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && dismiss();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  function dismiss() {
    setOpen(false);
    try {
      sessionStorage.setItem("rd-risk-alerts-seen", signature);
    } catch {}
  }

  if (!alerts.length) return null;

  const list = (
    <ul className="divide-y divide-red-100">
      {alerts.map((a) => (
        <li key={a.key}>
          <Link href={a.href} className="flex items-start justify-between gap-3 py-2.5 hover:bg-red-50/60 px-1 rounded-lg">
            <div>
              <div className="text-[13px] font-semibold text-red-800">{a.title}</div>
              <div className="text-[12px] text-red-700/80">{a.detail}</div>
            </div>
            <span className="text-[11px] font-semibold text-red-700 whitespace-nowrap mt-0.5">Take action →</span>
          </Link>
        </li>
      ))}
    </ul>
  );

  return (
    <>
      <section
        aria-labelledby="risk-alerts-title"
        className="mb-5 rounded-2xl border border-red-200 bg-red-50 p-4"
      >
        <div className="flex items-center gap-2 mb-1">
          <span className="inline-flex items-center rounded-full bg-red-600 text-white text-[10px] font-bold uppercase tracking-wider px-2 py-0.5">
            High risk
          </span>
          <h2 id="risk-alerts-title" className="text-[13px] font-bold text-red-900">
            {alerts.length} {alerts.length === 1 ? "item needs" : "items need"} your action
          </h2>
          <Link href="/settings/alerts" className="ml-auto text-[11px] font-semibold text-red-700 hover:underline">
            Set limits
          </Link>
        </div>
        {list}
      </section>

      {open && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-slate-900/50 p-4" onClick={dismiss}>
          <div
            role="alertdialog"
            aria-modal="true"
            aria-labelledby="risk-popup-title"
            className="w-full max-w-md rounded-2xl bg-white p-5 shadow-xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center gap-2 mb-2">
              <span className="inline-flex items-center rounded-full bg-red-600 text-white text-[10px] font-bold uppercase tracking-wider px-2 py-0.5">
                High risk
              </span>
              <h2 id="risk-popup-title" className="text-[15px] font-bold text-ink">
                {alerts.length} {alerts.length === 1 ? "alert" : "alerts"} need your attention
              </h2>
            </div>
            <div className="max-h-[60vh] overflow-y-auto">{list}</div>
            <div className="mt-4 flex justify-end">
              <button
                ref={closeRef}
                type="button"
                onClick={dismiss}
                className="px-4 py-2 rounded-xl bg-ink text-white text-[13px] font-semibold"
              >
                OK, got it
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
