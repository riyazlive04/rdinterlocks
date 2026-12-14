"use client";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Button, Card, Field, Input } from "@/components/ui";

type LimitDef = { key: string; label: string; unit: string };

export function AlertLimitsForm({
  limits,
  initial,
  onSave,
}: {
  limits: LimitDef[];
  initial: Record<string, number>;
  onSave: (data: Record<string, number>) => Promise<void>;
}) {
  const router = useRouter();
  const [form, setForm] = useState<Record<string, number>>(initial);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();

  return (
    <Card>
      <div className="grid sm:grid-cols-2 gap-x-4 gap-y-3">
        {limits.map((l) => (
          <Field key={l.key} label={l.label} hint={l.unit === "₹" ? "Alert when the amount reaches this (₹)" : `Alert at this many ${l.unit}`}>
            <Input
              type="number"
              min={0}
              step={l.unit === "₹" ? 100 : 1}
              aria-label={l.label}
              value={form[l.key] ?? 0}
              onChange={(e) => {
                setSaved(false);
                setForm({ ...form, [l.key]: Math.max(0, Number(e.target.value || 0)) });
              }}
            />
          </Field>
        ))}
      </div>
      {error && (
        <div role="alert" className="text-xs text-red-600 mt-3">
          {error}
        </div>
      )}
      <div className="flex items-center justify-end gap-3 mt-4">
        {saved && <span className="text-[12px] text-emerald-700">Saved</span>}
        <Button
          variant="primary"
          disabled={isPending}
          onClick={() =>
            startTransition(async () => {
              setError(null);
              try {
                await onSave(form);
                setSaved(true);
                router.refresh();
              } catch (e) {
                setError((e as Error).message || "Could not save");
              }
            })
          }
        >
          {isPending ? "Saving…" : "Save limits"}
        </Button>
      </div>
    </Card>
  );
}
