"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Button, Card, Select } from "@/components/ui";
import { Icon } from "@/components/icons";
import { FLOW_FIELDS, availableFields, mappingFor, paramMapProblem, type ParamMap } from "@/lib/wa-trigger";

type Step = {
  id?: string;
  stepOrder: number;
  delayMinutes: number;
  templateId: string;
  mediaId?: string | null;
  paramMap: ParamMap;
};
type SavedStep = Omit<Step, "id" | "mediaId"> & { mediaId: string | null };
type Template = { id: string; name: string; approved: boolean; needsVideo: boolean; params: string[]; body: string };
type Result = { ok: true; value: undefined } | { error: string };

const UNITS = [
  { key: "min", label: "minutes", minutes: 1 },
  { key: "hour", label: "hours", minutes: 60 },
  { key: "day", label: "days", minutes: 1440 },
] as const;
type Unit = (typeof UNITS)[number]["key"];
const unitMinutes = (u: Unit) => UNITS.find((x) => x.key === u)!.minutes;
/** The largest unit that shows the saved wait as a whole number. */
const bestUnit = (minutes: number): Unit =>
  minutes > 0 && minutes % 1440 === 0 ? "day" : minutes > 0 && minutes % 60 === 0 ? "hour" : "min";

export function StepBuilder({
  sequenceId,
  triggerEvent,
  steps,
  templates,
  videos,
  activeEnrollments,
  onSave,
}: {
  sequenceId: string;
  triggerEvent: string | null;
  steps: Step[];
  templates: Template[];
  videos: Array<{ id: string; name: string }>;
  activeEnrollments: number;
  onSave: (sequenceId: string, steps: SavedStep[]) => Promise<Result>;
}) {
  const router = useRouter();
  const [rows, setRows] = useState<Step[]>(steps);
  const [units, setUnits] = useState<Unit[]>(steps.map((s) => bestUnit(s.delayMinutes)));
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [isPending, startTransition] = useTransition();
  const locked = activeEnrollments > 0;
  const fields = FLOW_FIELDS.filter((f) => availableFields(triggerEvent).includes(f.key));

  const templateOf = (id: string) => templates.find((t) => t.id === id);

  const addStep = () => {
    setRows((r) => [
      ...r,
      { stepOrder: r.length + 1, delayMinutes: r.length === 0 ? 0 : 1440, templateId: "", paramMap: {} },
    ]);
    setUnits((u) => [...u, u.length === 0 ? "min" : "day"]);
  };
  const removeStep = (idx: number) => {
    setRows((r) => r.filter((_, i) => i !== idx).map((s, i) => ({ ...s, stepOrder: i + 1 })));
    setUnits((u) => u.filter((_, i) => i !== idx));
  };
  const move = (idx: number, dir: -1 | 1) => {
    const target = idx + dir;
    if (target < 0 || target >= rows.length) return;
    const swap = <T,>(list: T[]) => {
      const next = [...list];
      [next[idx], next[target]] = [next[target], next[idx]];
      return next;
    };
    setRows((r) => swap(r).map((s, i) => ({ ...s, stepOrder: i + 1 })));
    setUnits(swap);
  };
  const update = (idx: number, patch: Partial<Step>) => {
    setSaved(false);
    setRows((r) => r.map((s, i) => (i === idx ? { ...s, ...patch } : s)));
  };
  const setUnit = (idx: number, unit: Unit) => {
    const value = rows[idx].delayMinutes / unitMinutes(units[idx]);
    setUnits((u) => u.map((x, i) => (i === idx ? unit : x)));
    update(idx, { delayMinutes: Math.round(value * unitMinutes(unit)) });
  };

  const problemOf = (s: Step): string | null => {
    const t = templateOf(s.templateId);
    if (!t) return "Choose a template.";
    if (t.needsVideo && !s.mediaId) return `${t.name} sends a video — choose its video.`;
    return paramMapProblem(t.params, s.paramMap, triggerEvent);
  };

  const save = () => {
    const bad = rows.find((r) => problemOf(r));
    if (bad) {
      setError(`Step ${bad.stepOrder}: ${problemOf(bad)}`);
      return;
    }
    setError(null);
    startTransition(async () => {
      const res = await onSave(
        sequenceId,
        rows.map((r) => ({
          stepOrder: r.stepOrder,
          delayMinutes: r.delayMinutes,
          templateId: r.templateId,
          mediaId: templateOf(r.templateId)?.needsVideo ? (r.mediaId ?? null) : null,
          paramMap: r.paramMap,
        }))
      );
      if ("error" in res) return setError(res.error);
      setSaved(true);
      router.refresh();
    });
  };

  return (
    <div className="space-y-3">
      {locked && (
        <Card className="border-amber-300 bg-amber-50">
          <div className="text-[12.5px] text-ink">
            {activeEnrollments} lead(s) are in this flow right now — steps are locked until they finish, stop, or you
            stop them from the WhatsApp dashboard.
          </div>
        </Card>
      )}
      {templates.length === 0 && (
        <Card className="border-amber-300 bg-amber-50">
          <div className="text-[12.5px] text-ink">
            No active templates yet — sync them under WhatsApp → Templates before building steps.
          </div>
        </Card>
      )}

      <Card>
        <ol className="space-y-3">
          {rows.map((s, idx) => {
            const t = templateOf(s.templateId);
            const unit = units[idx];
            return (
              <li key={s.id ?? `new-${idx}`} className="bg-slate-50 rounded-xl p-3 space-y-2.5">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="w-6 text-center text-[12px] font-bold text-slate-400 num">{idx + 1}</span>
                  <span className="text-[12px] text-slate-600">Wait</span>
                  <input
                    type="number"
                    min={0}
                    step="any"
                    value={+(s.delayMinutes / unitMinutes(unit)).toFixed(2)}
                    disabled={locked}
                    onChange={(e) =>
                      update(idx, {
                        delayMinutes: Math.max(0, Math.round((Number(e.target.value) || 0) * unitMinutes(unit))),
                      })
                    }
                    className="w-20 px-2 py-2 rounded-lg border border-slate-200 text-[13px] text-right num disabled:bg-slate-100"
                    aria-label={`Step ${idx + 1} wait`}
                  />
                  <Select
                    value={unit}
                    onChange={(e) => setUnit(idx, e.target.value as Unit)}
                    disabled={locked}
                    className="!w-28"
                    aria-label={`Step ${idx + 1} wait unit`}
                  >
                    {UNITS.map((u) => (
                      <option key={u.key} value={u.key}>
                        {u.label}
                      </option>
                    ))}
                  </Select>
                  <span className="text-[12px] text-slate-600">
                    {idx === 0 ? "after the flow starts, then send" : "after the previous message, then send"}
                  </span>
                  {!locked && (
                    <div className="ml-auto flex items-center gap-0.5">
                      <button
                        onClick={() => move(idx, -1)}
                        disabled={idx === 0}
                        className="w-6 h-6 rounded hover:bg-slate-200 flex items-center justify-center disabled:opacity-30"
                        aria-label={`Move step ${idx + 1} up`}
                      >
                        <Icon.ArrowUp size={13} />
                      </button>
                      <button
                        onClick={() => move(idx, 1)}
                        disabled={idx === rows.length - 1}
                        className="w-6 h-6 rounded hover:bg-slate-200 flex items-center justify-center disabled:opacity-30"
                        aria-label={`Move step ${idx + 1} down`}
                      >
                        <Icon.ArrowDown size={13} />
                      </button>
                      <button
                        onClick={() => removeStep(idx)}
                        className="w-6 h-6 rounded hover:bg-red-100 flex items-center justify-center text-red-600"
                        aria-label={`Remove step ${idx + 1}`}
                      >
                        <Icon.Trash size={13} />
                      </button>
                    </div>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-2 pl-8">
                  <Select
                    value={s.templateId}
                    onChange={(e) => update(idx, { templateId: e.target.value })}
                    disabled={locked}
                    className="flex-1 min-w-[180px]"
                    aria-label={`Step ${idx + 1} template`}
                  >
                    <option value="">- template -</option>
                    {templates.map((x) => (
                      <option key={x.id} value={x.id}>
                        {x.name}
                        {!x.approved ? " (not yet approved)" : ""}
                      </option>
                    ))}
                  </Select>
                  {t?.needsVideo && (
                    <Select
                      value={s.mediaId ?? ""}
                      onChange={(e) => update(idx, { mediaId: e.target.value || null })}
                      disabled={locked}
                      className="flex-1 min-w-[160px]"
                      aria-label={`Step ${idx + 1} video`}
                    >
                      <option value="">- video -</option>
                      {videos.map((v) => (
                        <option key={v.id} value={v.id}>
                          {v.name}
                        </option>
                      ))}
                    </Select>
                  )}
                </div>

                {t && t.params.length > 0 && (
                  <div className="pl-8 grid sm:grid-cols-2 gap-2">
                    {t.params.map((p) => {
                      const m = mappingFor(p, s.paramMap);
                      const value = !m ? "" : "text" in m ? "text" : `field:${m.field}`;
                      return (
                        <div key={p} className="flex flex-wrap items-center gap-1.5">
                          <code className="text-[11.5px] text-slate-600">{`{{${p}}}`}</code>
                          <Select
                            value={value}
                            disabled={locked}
                            onChange={(e) => {
                              const v = e.target.value;
                              update(idx, {
                                paramMap: {
                                  ...s.paramMap,
                                  [p]: v === "text" ? { text: "" } : { field: v.replace("field:", "") },
                                },
                              });
                            }}
                            className="flex-1 min-w-[150px]"
                            aria-label={`Step ${idx + 1}: what fills ${p}`}
                          >
                            <option value="">- choose -</option>
                            {fields.map((f) => (
                              <option key={f.key} value={`field:${f.key}`}>
                                {f.label}
                              </option>
                            ))}
                            {m && "field" in m && !fields.some((f) => f.key === m.field) && (
                              <option value={value}>{m.field} (not available for this trigger)</option>
                            )}
                            <option value="text">Fixed text…</option>
                          </Select>
                          {m && "text" in m && (
                            <input
                              value={m.text}
                              maxLength={500}
                              disabled={locked}
                              onChange={(e) =>
                                update(idx, { paramMap: { ...s.paramMap, [p]: { text: e.target.value } } })
                              }
                              className="flex-1 min-w-[150px] px-2 py-2 rounded-lg border border-slate-200 text-[13px] disabled:bg-slate-100"
                              aria-label={`Step ${idx + 1}: fixed text for ${p}`}
                            />
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}

                {t?.body && (
                  <div className="pl-8">
                    <div className="text-[11px] text-slate-500 mb-1">Preview (sample values)</div>
                    <p className="whitespace-pre-wrap text-[12.5px] bg-white border border-slate-200 rounded-lg p-2.5 text-ink">
                      {preview(t.body, s.paramMap)}
                    </p>
                  </div>
                )}
              </li>
            );
          })}
          {rows.length === 0 && <li className="text-center text-[13px] text-slate-500 py-6">No steps yet.</li>}
        </ol>

        {!locked && (
          <div className="mt-3">
            <Button onClick={addStep} variant="secondary" size="sm" disabled={templates.length === 0}>
              <Icon.Plus size={14} /> Add step
            </Button>
          </div>
        )}

        {error && (
          <div role="alert" className="text-xs text-red-600 mt-2">
            {error}
          </div>
        )}
        {saved && !error && <div className="text-xs text-emerald-700 mt-2">Saved.</div>}

        {!locked && (
          <div className="mt-3">
            <Button onClick={save} disabled={isPending} variant="primary">
              {isPending ? "Saving…" : "Save steps"}
            </Button>
          </div>
        )}
      </Card>
    </div>
  );
}

/** The template body with each placeholder shown as its sample value or fixed text. */
function preview(body: string, map: ParamMap): string {
  return body.replace(/\{\{\s*([a-z0-9_]+)\s*\}\}/g, (whole, p: string) => {
    const m = mappingFor(p, map);
    if (!m) return whole;
    if ("text" in m) return m.text || whole;
    return FLOW_FIELDS.find((f) => f.key === m.field)?.sample ?? whole;
  });
}
