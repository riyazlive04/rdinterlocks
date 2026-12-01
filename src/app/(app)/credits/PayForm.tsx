"use client";

import { useEffect, useRef } from "react";
import { useRouter } from "next/navigation";
import { auraPopupTarget } from "@/lib/aura-popup-message";

const POPUP = "auratel-payment";

// Opens Auratel's pay page in a popup so this tab (and its login) stays put.
// Popup blocked → the form falls back to a same-tab POST (the old redirect flow).
export function PayForm({ auraOrigin }: { auraOrigin: string | null }) {
  const router = useRouter();
  const formRef = useRef<HTMLFormElement>(null);
  const timer = useRef<ReturnType<typeof setInterval>>();

  useEffect(() => {
    function onMessage(e: MessageEvent) {
      const to = auraPopupTarget(e.origin, e.data, auraOrigin);
      if (to) router.push(to);
    }
    window.addEventListener("message", onMessage);
    return () => {
      window.removeEventListener("message", onMessage);
      clearInterval(timer.current);
    };
  }, [auraOrigin, router]);

  function onSubmit() {
    const form = formRef.current!;
    const popup = window.open("", POPUP, "popup,width=480,height=760");
    if (!popup) {
      form.removeAttribute("target");
      return;
    }
    form.target = POPUP;
    // If the message never arrives (e.g. RD opened on a host Aura doesn't target),
    // still pick up the new balance once the popup closes.
    clearInterval(timer.current);
    timer.current = setInterval(() => {
      if (popup.closed) {
        clearInterval(timer.current);
        router.refresh();
      }
    }, 1000);
  }

  return (
    <form
      ref={formRef}
      method="POST"
      action="/credits/pay"
      target={POPUP}
      onSubmit={onSubmit}
      className="flex flex-wrap gap-2 items-end"
    >
      <div>
        <label
          htmlFor="topup-rupees"
          className="block text-[11px] font-semibold uppercase tracking-wider text-slate-500 mb-1"
        >
          Amount (₹)
        </label>
        <input
          id="topup-rupees"
          name="rupees"
          type="number"
          step="1"
          min="1"
          max="500000"
          required
          placeholder="1000"
          className="w-36 px-3 py-2 rounded-xl bg-white border border-slate-200 text-[13px]"
        />
      </div>
      <button className="px-4 py-2 rounded-xl bg-brand-red text-white text-[13px] font-semibold">
        Continue to Auratel
      </button>
    </form>
  );
}
