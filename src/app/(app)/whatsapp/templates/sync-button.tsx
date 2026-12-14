"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui";

export function SyncFromWasiButton({ onSync }: { onSync: () => Promise<{ synced: number; approved: number }> }) {
  const router = useRouter();
  const [msg, setMsg] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();

  const sync = () =>
    startTransition(async () => {
      try {
        const r = await onSync();
        setMsg(`${r.synced} templates synced, ${r.approved} approved.`);
        router.refresh();
      } catch (e) {
        setMsg(e instanceof Error ? e.message : "Sync failed");
      }
    });

  return (
    <div className="flex items-center gap-2">
      {msg && (
        <span role="status" className="text-[12px] text-slate-500">
          {msg}
        </span>
      )}
      <Button onClick={sync} disabled={isPending} variant="secondary" size="sm">
        {isPending ? "Syncing…" : "Sync from WASI"}
      </Button>
    </div>
  );
}
