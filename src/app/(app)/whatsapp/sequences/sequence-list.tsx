"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { Button, Card, Field, Input, Pill, Select } from "@/components/ui";
import { Icon } from "@/components/icons";
import { EVENT_PREFIX, FLOW_EVENTS, isAfterSale } from "@/lib/wa-trigger";

export type SequenceRow = {
  id: string;
  name: string;
  active: boolean;
  triggerStageId: string | null;
  triggerStageName: string | null;
  stopOnWonLost: boolean;
  stepCount: number;
  activeEnrollments: number;
};

type SequenceInput = { name: string; triggerStageId?: string; active: boolean; stopOnWonLost: boolean };
type Result<T = undefined> = { ok: true; value: T } | { error: string };

const EMPTY: SequenceInput = { name: "", triggerStageId: "", active: true, stopOnWonLost: true };

export function SequenceList({
  sequences,
  stages,
  onCreate,
  onUpdate,
  onDeactivate,
}: {
  sequences: SequenceRow[];
  stages: Array<{ id: string; name: string }>;
  onCreate: (data: SequenceInput) => Promise<Result<string>>;
  onUpdate: (id: string, data: SequenceInput) => Promise<Result>;
  onDeactivate: (id: string) => Promise<void>;
}) {
  const router = useRouter();
  const [adding, setAdding] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [form, setForm] = useState<SequenceInput>(EMPTY);
  const [error, setError] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();

  const startAdd = () => {
    setAdding(true);
    setEditingId(null);
    setForm(EMPTY);
    setError(null);
  };
  const startEdit = (s: SequenceRow) => {
    setEditingId(s.id);
    setAdding(false);
    setForm({ name: s.name, triggerStageId: s.triggerStageId ?? "", active: s.active, stopOnWonLost: s.stopOnWonLost });
    setError(null);
  };
  const cancel = () => {
    setAdding(false);
    setEditingId(null);
    setError(null);
  };

  const submit = () => {
    if (!form.name.trim()) {
      setError("Name is required");
      return;
    }
    setError(null);
    startTransition(async () => {
      try {
        const res = editingId ? await onUpdate(editingId, form) : await onCreate(form);
        if ("error" in res) return setError(res.error);
        if (editingId) {
          cancel();
          router.refresh();
        } else {
          router.push(`/whatsapp/sequences/${res.value}`);
        }
      } catch (e) {
        setError(e instanceof Error ? e.message : "Save failed");
      }
    });
  };

  const deactivate = (s: SequenceRow) => {
    if (!confirm(`Deactivate "${s.name}"? Active enrollments will stop.`)) return;
    startTransition(async () => {
      try {
        await onDeactivate(s.id);
        router.refresh();
      } catch (e) {
        alert(e instanceof Error ? e.message : "Could not deactivate");
      }
    });
  };

  return (
    <div className="space-y-3">
      {(adding || editingId) && (
        <Card className="border-2 border-brand-red/30">
          <div className="grid sm:grid-cols-2 gap-3">
            <Field label="Name">
              <Input
                value={form.name}
                onChange={(e) => setForm({ ...form, name: e.target.value })}
                placeholder="e.g. New enquiry follow-up"
                autoFocus
              />
            </Field>
            <Field label="Starts when" hint="Leave as manual to add leads by hand only">
              <Select
                value={form.triggerStageId}
                onChange={(e) => {
                  const t = e.target.value;
                  // Leaving an after-sale trigger (where the switch is forced off) restores the safe default.
                  const wasAfterSale = isAfterSale(form.triggerStageId?.replace(EVENT_PREFIX, "") ?? null);
                  const nowAfterSale = isAfterSale(t.replace(EVENT_PREFIX, ""));
                  setForm({
                    ...form,
                    triggerStageId: t,
                    stopOnWonLost: wasAfterSale && !nowAfterSale ? true : form.stopOnWonLost,
                  });
                }}
              >
                <option value="">- manual only -</option>
                <optgroup label="Something happens">
                  {FLOW_EVENTS.map((e) => (
                    <option key={e.key} value={EVENT_PREFIX + e.key}>
                      {e.label}
                    </option>
                  ))}
                </optgroup>
                <optgroup label="Lead enters stage">
                  {stages.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                    </option>
                  ))}
                </optgroup>
              </Select>
            </Field>
            <Field label="Status">
              <label className="flex items-center gap-2 text-[13px] py-2.5">
                <input
                  type="checkbox"
                  checked={form.active}
                  onChange={(e) => setForm({ ...form, active: e.target.checked })}
                />
                Active
              </label>
            </Field>
            {!isAfterSale(form.triggerStageId?.replace(EVENT_PREFIX, "") ?? null) && (
              <Field label="When the lead is won or lost">
                <label className="flex items-center gap-2 text-[13px] py-2.5">
                  <input
                    type="checkbox"
                    checked={form.stopOnWonLost}
                    onChange={(e) => setForm({ ...form, stopOnWonLost: e.target.checked })}
                  />
                  Stop this flow
                </label>
              </Field>
            )}
          </div>
          {error && <div className="text-xs text-red-600 mt-2">{error}</div>}
          <div className="flex gap-2 mt-3">
            <Button onClick={submit} disabled={isPending} variant="primary">
              {isPending ? "Saving…" : editingId ? "Update" : "Create & add steps"}
            </Button>
            <Button onClick={cancel} variant="ghost">
              Cancel
            </Button>
          </div>
        </Card>
      )}

      {!adding && !editingId && (
        <div className="flex justify-end">
          <Button onClick={startAdd} variant="primary" size="sm">
            <Icon.Plus size={14} stroke={2.4} /> New flow
          </Button>
        </div>
      )}

      {sequences.length === 0 ? (
        <Card>
          <div className="text-center text-sm text-slate-500 py-6">No automation flows yet.</div>
        </Card>
      ) : (
        <div className="space-y-2">
          {sequences.map((s) => (
            <Card key={s.id} padding="tight">
              <div className="flex items-center gap-3">
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-2">
                    <Link href={`/whatsapp/sequences/${s.id}`} className="font-semibold text-ink hover:underline">
                      {s.name}
                    </Link>
                    {!s.active && <Pill tone="slate">Inactive</Pill>}
                    {s.activeEnrollments > 0 && <Pill tone="blue">{s.activeEnrollments} active</Pill>}
                  </div>
                  <div className="text-[11px] text-slate-500 mt-0.5">
                    {s.stepCount} step{s.stepCount === 1 ? "" : "s"} ·{" "}
                    {s.triggerStageName ? `starts on "${s.triggerStageName}"` : "manual enrollment only"}
                  </div>
                </div>
                <div className="inline-flex gap-1">
                  <button
                    onClick={() => startEdit(s)}
                    className="w-7 h-7 rounded-md hover:bg-slate-100 flex items-center justify-center text-slate-600"
                    aria-label="Edit"
                  >
                    <Icon.Pencil size={14} />
                  </button>
                  {s.active && (
                    <button
                      onClick={() => deactivate(s)}
                      className="w-7 h-7 rounded-md hover:bg-red-50 flex items-center justify-center text-red-600"
                      aria-label="Deactivate"
                    >
                      <Icon.Trash size={14} />
                    </button>
                  )}
                </div>
              </div>
            </Card>
          ))}
        </div>
      )}
    </div>
  );
}
