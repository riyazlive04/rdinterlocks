"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Button, Card, Field, Input, Pill, Select, Textarea } from "@/components/ui";
import { Icon } from "@/components/icons";

type MatchType = "contains" | "exact" | "any";
type Rule = {
  id: string;
  name: string;
  matchType: MatchType;
  keywords: string[];
  replyText: string;
  active: boolean;
  sortOrder: number;
};
type RuleInput = Omit<Rule, "id">;
type Result = { ok: true; value: undefined } | { error: string };

const MATCH_LABELS: Record<MatchType, string> = {
  contains: "Message contains a keyword",
  exact: "Message is exactly a keyword",
  any: "Any message (fallback)",
};

export function AutoReplyList({
  rules,
  webhookConfigured,
  onSave,
  onDelete,
}: {
  rules: Rule[];
  webhookConfigured: boolean;
  onSave: (id: string | null, data: RuleInput) => Promise<Result>;
  onDelete: (id: string) => Promise<void>;
}) {
  const router = useRouter();
  const [editing, setEditing] = useState<string | "new" | null>(null);
  const [form, setForm] = useState<RuleInput & { keywordText: string }>(blank(rules));
  const [error, setError] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();

  const open = (r: Rule | null) => {
    setEditing(r ? r.id : "new");
    setForm(r ? { ...r, keywordText: r.keywords.join(", ") } : blank(rules));
    setError(null);
  };

  const save = () => {
    const { keywordText, ...rest } = form;
    startTransition(async () => {
      const res = await onSave(editing === "new" ? null : editing, {
        ...rest,
        keywords: keywordText.split(/[,\n]/).map((k) => k.trim()),
      });
      if ("error" in res) return setError(res.error);
      setEditing(null);
      router.refresh();
    });
  };

  const remove = (r: Rule) => {
    if (!confirm(`Delete the rule "${r.name}"?`)) return;
    startTransition(async () => {
      await onDelete(r.id);
      router.refresh();
    });
  };

  return (
    <div className="space-y-3">
      {!webhookConfigured && (
        <Card className="border-amber-300 bg-amber-50">
          <div className="text-[12.5px] text-ink">
            Incoming messages aren&apos;t connected yet (WASI_WEBHOOK_SECRET is not set on the server), so these rules
            won&apos;t answer anyone until the WASI webhook is set up.
          </div>
        </Card>
      )}

      {editing && (
        <Card className="border-2 border-brand-red/30">
          <div className="grid sm:grid-cols-2 gap-3">
            <Field label="Name">
              <Input
                value={form.name}
                onChange={(e) => setForm({ ...form, name: e.target.value })}
                placeholder="e.g. Price enquiry"
                autoFocus
              />
            </Field>
            <Field label="Answer when">
              <Select
                value={form.matchType}
                onChange={(e) => setForm({ ...form, matchType: e.target.value as MatchType })}
              >
                {(Object.keys(MATCH_LABELS) as MatchType[]).map((k) => (
                  <option key={k} value={k}>
                    {MATCH_LABELS[k]}
                  </option>
                ))}
              </Select>
            </Field>
            {form.matchType !== "any" && (
              <Field label="Keywords" hint="Separate with commas — English and Tamil both work, e.g. price, rate, விலை">
                <Input value={form.keywordText} onChange={(e) => setForm({ ...form, keywordText: e.target.value })} />
              </Field>
            )}
            <Field label="Order" hint="Lower numbers are checked first">
              <Input
                type="number"
                min={0}
                value={form.sortOrder}
                onChange={(e) => setForm({ ...form, sortOrder: Math.max(0, Math.floor(Number(e.target.value) || 0)) })}
              />
            </Field>
            <div className="sm:col-span-2">
              <Field label="Reply" hint={`${form.replyText.length}/1000 — sent as a normal WhatsApp message`}>
                <Textarea
                  rows={4}
                  maxLength={1000}
                  value={form.replyText}
                  onChange={(e) => setForm({ ...form, replyText: e.target.value })}
                />
              </Field>
            </div>
            <label className="flex items-center gap-2 text-[13px]">
              <input
                type="checkbox"
                checked={form.active}
                onChange={(e) => setForm({ ...form, active: e.target.checked })}
              />
              Active
            </label>
          </div>
          {error && (
            <div role="alert" className="text-xs text-red-600 mt-2">
              {error}
            </div>
          )}
          <div className="flex gap-2 mt-3">
            <Button onClick={save} disabled={isPending} variant="primary">
              {isPending ? "Saving…" : "Save"}
            </Button>
            <Button onClick={() => setEditing(null)} variant="ghost">
              Cancel
            </Button>
          </div>
        </Card>
      )}

      {!editing && (
        <div className="flex justify-end">
          <Button onClick={() => open(null)} variant="primary" size="sm">
            <Icon.Plus size={14} stroke={2.4} /> New reply
          </Button>
        </div>
      )}

      {rules.length === 0 ? (
        <Card>
          <div className="text-center text-sm text-slate-500 py-6">No chatbot replies yet.</div>
        </Card>
      ) : (
        <div className="space-y-2">
          {rules.map((r) => (
            <Card key={r.id} padding="tight">
              <div className="flex items-start gap-3">
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="font-semibold text-ink">{r.name}</span>
                    {!r.active && <Pill tone="slate">Off</Pill>}
                    <span className="text-[11px] text-slate-500">
                      {r.matchType === "any"
                        ? "any message"
                        : `${r.matchType === "exact" ? "is" : "contains"}: ${r.keywords.join(", ")}`}
                    </span>
                  </div>
                  <p className="text-[12.5px] text-slate-700 mt-1 whitespace-pre-wrap line-clamp-3">{r.replyText}</p>
                </div>
                <div className="inline-flex gap-1">
                  <button
                    onClick={() => open(r)}
                    className="w-7 h-7 rounded-md hover:bg-slate-100 flex items-center justify-center text-slate-600"
                    aria-label={`Edit ${r.name}`}
                  >
                    <Icon.Pencil size={14} />
                  </button>
                  <button
                    onClick={() => remove(r)}
                    className="w-7 h-7 rounded-md hover:bg-red-50 flex items-center justify-center text-red-600"
                    aria-label={`Delete ${r.name}`}
                  >
                    <Icon.Trash size={14} />
                  </button>
                </div>
              </div>
            </Card>
          ))}
        </div>
      )}
    </div>
  );
}

function blank(rules: Rule[]): RuleInput & { keywordText: string } {
  const next = rules.reduce((m, r) => Math.max(m, r.sortOrder), 0) + 10;
  return {
    name: "",
    matchType: "contains",
    keywords: [],
    keywordText: "",
    replyText: "",
    active: true,
    sortOrder: next,
  };
}
