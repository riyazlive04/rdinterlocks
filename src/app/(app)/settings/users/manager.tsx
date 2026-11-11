"use client";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Button, Card, Field, Input, Select, Pill } from "@/components/ui";
import { Icon } from "@/components/icons";
import { DEFAULT_AREAS_BY_ROLE } from "@/lib/access";
import { ROLES, isFullAccess, minPasswordLength, passwordProblem, roleLabel, type Role } from "@/lib/roles";

type Area = { key: string; label: string };

/** The payroll half, merged in from the old Employee table on 2026-11-10. */
type PayType = "monthly" | "daily" | "hourly";
type PayFrequency = "weekly" | "monthly";

const PAY_TYPES = ["monthly", "daily", "hourly"] as const;
const PAY_FREQUENCIES = ["weekly", "monthly"] as const;

type Payroll = {
  jobTitle: string;
  payType: PayType;
  payRate: number;
  payFrequency: PayFrequency;
  phone: string;
};

// Read side: Prisma hands these back as plain strings, narrowed on edit the
// same way `role` already is.
type User = {
  id: string;
  name: string;
  role: string;
  active: boolean;
  permissions: string[];
  jobTitle: string;
  payType: string;
  payRate: number;
  payFrequency: string;
  phone: string;
};

type CreateData = { name: string; password: string; role: Role; permissions: string[] } & Payroll;
type UpdateData = {
  name: string;
  role: Role;
  permissions: string[];
  active: boolean;
  password?: string;
} & Payroll;

// Two role strings share the label "Owner" (admin is the legacy spelling of
// owner), so the raw key is appended when it differs from the label. That
// keeps all six of ROLES selectable without two identical options.
function roleOptionLabel(r: Role): string {
  const label = roleLabel(r);
  return label.toLowerCase() === r ? label : `${label} (${r})`;
}

type AreaGroup = { key: string; label: string; areas: Area[] };

export function UsersManager({
  areaGroups,
  users,
  onCreate,
  onUpdate,
  onDelete,
}: {
  /** Areas in their five groups — the same vocabulary the sidebar uses. */
  areaGroups: AreaGroup[];
  users: User[];
  onCreate: (d: CreateData) => Promise<void>;
  onUpdate: (id: string, d: UpdateData) => Promise<void>;
  onDelete: (id: string) => Promise<void>;
}) {
  const router = useRouter();
  const [editing, setEditing] = useState<string | "new" | null>(null);
  const [name, setName] = useState("");
  const [password, setPassword] = useState("");
  const [role, setRole] = useState<Role>("manager");
  const [perms, setPerms] = useState<Set<string>>(new Set());
  const [active, setActive] = useState(true);
  const [jobTitle, setJobTitle] = useState("");
  const [payType, setPayType] = useState<PayType>("monthly");
  const [payRate, setPayRate] = useState("");
  const [payFrequency, setPayFrequency] = useState<PayFrequency>("monthly");
  const [phone, setPhone] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();

  const payroll = (): Payroll => ({
    jobTitle: jobTitle.trim(),
    payType,
    payRate: Number(payRate || 0),
    payFrequency,
    phone: phone.trim(),
  });

  const defaultsFor = (r: Role) => DEFAULT_AREAS_BY_ROLE[r] ?? [];

  /**
   * Picking a role suggests that role's default areas — it never imposes
   * them.
   *
   * For a NEW user the defaults are applied straight away: there is nothing
   * to lose, and the owner watches the checkboxes fill in, so the change is
   * visible before they save. For an EXISTING user nothing is touched —
   * their areas were set by hand at some point and silently replacing them
   * on a role change would be a quiet data loss. Instead the defaults are
   * offered as a button below, which the owner can press and then edit.
   */
  const changeRole = (next: Role) => {
    setRole(next);
    if (editing === "new") setPerms(new Set(defaultsFor(next)));
  };

  const applyDefaults = () => setPerms(new Set(defaultsFor(role)));

  const startNew = () => {
    setEditing("new");
    setName("");
    setPassword("");
    setRole("manager");
    setPerms(new Set(defaultsFor("manager")));
    setActive(true);
    setJobTitle("");
    setPayType("monthly");
    setPayRate("");
    setPayFrequency("monthly");
    setPhone("");
    setError(null);
  };
  const startEdit = (u: User) => {
    setEditing(u.id);
    setName(u.name);
    setPassword("");
    setRole((ROLES.includes(u.role as Role) ? u.role : "staff") as Role);
    setPerms(new Set(u.permissions));
    setActive(u.active);
    setJobTitle(u.jobTitle);
    // Same narrowing as `role` above: a legacy row holding anything else
    // falls back to the default rather than rendering an empty dropdown.
    setPayType((PAY_TYPES.includes(u.payType as PayType) ? u.payType : "monthly") as PayType);
    setPayRate(u.payRate ? String(u.payRate) : "");
    setPayFrequency(
      (PAY_FREQUENCIES.includes(u.payFrequency as PayFrequency) ? u.payFrequency : "monthly") as PayFrequency
    );
    setPhone(u.phone);
    setError(null);
  };
  const cancel = () => {
    setEditing(null);
    setError(null);
  };

  const togglePerm = (k: string) =>
    setPerms((s) => {
      const n = new Set(s);
      if (n.has(k)) n.delete(k);
      else n.add(k);
      return n;
    });

  const save = () => {
    setError(null);
    if (!name.trim()) return setError("Name is required");
    // Same rule as the server action, from the same function, so the inline
    // message and the refusal can never drift apart. Checked against the
    // role being granted: an owner or manager needs 8, others 4.
    if (editing === "new" || password) {
      const problem = passwordProblem(role, password);
      if (problem) return setError(problem);
    }
    // The server rejects a negative rate too; this is so the form says so
    // before a round trip. Blank is fine and means zero — "not tracked".
    const rate = Number(payRate || 0);
    if (!Number.isFinite(rate) || rate < 0) {
      return setError("Pay rate must be a positive number, or blank if they draw no salary.");
    }
    // A full-access role never stores per-area grants (isAdmin short-circuits
    // can()), so don't carry the previous role's areas across with it — e.g.
    // promoting a telecaller to manager would otherwise file their old leads
    // grant under a manager who needs none of it.
    const permissions = isFullAccess(role) ? [] : Array.from(perms);
    startTransition(async () => {
      try {
        if (editing === "new") {
          await onCreate({ name: name.trim(), password, role, permissions, ...payroll() });
        } else if (editing) {
          await onUpdate(editing, {
            name: name.trim(),
            role,
            permissions,
            active,
            // Validated above against the role's own minimum; a blank field
            // means "keep the current password".
            password: password || undefined,
            ...payroll(),
          });
        }
        setEditing(null);
        router.refresh();
      } catch (e) {
        setError(e instanceof Error ? e.message : "Save failed");
      }
    });
  };

  const remove = (u: User) => {
    if (!confirm(`Delete login for ${u.name}?`)) return;
    startTransition(async () => {
      try {
        await onDelete(u.id);
        router.refresh();
      } catch (e) {
        alert(e instanceof Error ? e.message : "Delete failed");
      }
    });
  };

  // What the current role's defaults would add or remove, so the owner can
  // see what the button does before pressing it.
  // Flat view, only for naming areas in the defaults hint below.
  const areas = areaGroups.flatMap((g) => g.areas);
  const suggested = defaultsFor(role);
  const defaultsDiffer =
    suggested.length > 0 &&
    (suggested.length !== perms.size || suggested.some((k) => !perms.has(k)));

  const form = (
    <Card className="border-2 border-brand-red/30">
      <div className="grid sm:grid-cols-2 gap-3">
        <Field label="Name">
          <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Manager" autoFocus />
        </Field>
        <Field
          label={editing === "new" ? "Password" : "New password (leave blank to keep)"}
          hint="They log in with this password."
        >
          <Input
            type="text"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder={
              editing === "new"
                ? `min ${minPasswordLength(role)} characters`
                : `unchanged — or type a new one (min ${minPasswordLength(role)})`
            }
          />
        </Field>
        <Field
          label="Role"
          hint="The role also decides who can assign them tasks: work only flows downward."
        >
          {/* All six roles from lib/roles.ts — supervisor included, which
              this dropdown used to be unable to express. */}
          <Select value={role} onChange={(e) => changeRole(e.target.value as Role)}>
            {ROLES.map((r) => (
              <option key={r} value={r}>
                {roleOptionLabel(r)}
                {isFullAccess(r) ? " · full access" : ""}
              </option>
            ))}
          </Select>
        </Field>
        {editing !== "new" && (
          <Field label="Status">
            <Select value={active ? "1" : "0"} onChange={(e) => setActive(e.target.value === "1")}>
              <option value="1">Active</option>
              <option value="0">Disabled (can&apos;t log in)</option>
            </Select>
          </Field>
        )}
      </div>

      {/* Pay and personnel — one row per person since the Employee table was
          merged in, so this is the only place a salary is set. Left blank for
          an office login that draws no salary; rate 0 reads as "not tracked"
          on the Employees screen rather than as ₹0 owed. */}
      <div className="mt-4 pt-4 border-t border-slate-200">
        <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 mb-2">
          Pay &amp; details
        </div>
        <div className="grid sm:grid-cols-2 gap-3">
          <Field label="Job title" hint="What they actually do — a label, not an access level.">
            <Input
              value={jobTitle}
              onChange={(e) => setJobTitle(e.target.value)}
              placeholder="driver, watchman, supervisor…"
            />
          </Field>
          <Field label="Phone">
            <Input value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="Optional" />
          </Field>
          <Field label="Pay type">
            <Select value={payType} onChange={(e) => setPayType(e.target.value as PayType)}>
              <option value="monthly">Monthly</option>
              <option value="daily">Daily</option>
              <option value="hourly">Hourly</option>
            </Select>
          </Field>
          <Field label="Pay rate (₹)" hint="Leave blank if they draw no salary here.">
            <Input
              type="number"
              min="0"
              step="1"
              value={payRate}
              onChange={(e) => setPayRate(e.target.value)}
              placeholder="0"
            />
          </Field>
          <Field label="Salary frequency">
            <Select
              value={payFrequency}
              onChange={(e) => setPayFrequency(e.target.value as PayFrequency)}
            >
              <option value="monthly">Monthly</option>
              <option value="weekly">Weekly</option>
            </Select>
          </Field>
        </div>
      </div>

      {isFullAccess(role) ? (
        <div className="mt-3 text-[12px] text-slate-500">
          {roleLabel(role)}s can see and do everything, including revenue and user management.
          Per-area grants are not stored for them.
        </div>
      ) : (
        <div className="mt-3">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 mb-2">
            Areas this user can access
          </div>

          {/* The defaults are a starting point, never enforced — and for an
              existing user they are applied only when the owner asks, so a
              role change can't quietly wipe areas granted by hand. */}
          {defaultsDiffer && (
            <div className="mb-2 flex flex-wrap items-center gap-2 rounded-lg bg-brand-blueLight/60 border border-brand-blue/20 px-2.5 py-2">
              <span className="text-[12px] text-ink">
                Usual areas for a {roleLabel(role)}:{" "}
                <strong>
                  {suggested
                    .map((k) => areas.find((a) => a.key === k)?.label ?? k)
                    .join(", ")}
                </strong>
              </span>
              <Button onClick={applyDefaults} variant="secondary" size="sm">
                Use these
              </Button>
            </div>
          )}

          {/* Grouped, not a flat wall of 22. Same reasoning as the sidebar
              in phase 6, and this is the screen where a mis-click hands
              somebody the payroll. */}
          <div className="space-y-3">
            {areaGroups.map((g) => {
              const onCount = g.areas.filter((a) => perms.has(a.key)).length;
              return (
                <div key={g.key}>
                  <div className="flex items-baseline justify-between mb-1.5">
                    <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                      {g.label}
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        // All-or-nothing for the group: the common case is
                        // "this person does the money side" rather than four
                        // separate clicks.
                        const all = onCount === g.areas.length;
                        setPerms((s) => {
                          const n = new Set(s);
                          for (const a of g.areas) {
                            if (all) n.delete(a.key);
                            else n.add(a.key);
                          }
                          return n;
                        });
                      }}
                      className="text-[11px] font-semibold text-brand-blue hover:underline"
                    >
                      {onCount === g.areas.length ? "none" : "all"}
                    </button>
                  </div>
                  <div className="grid grid-cols-2 sm:grid-cols-3 gap-1.5">
                    {g.areas.map((a) => {
                      const on = perms.has(a.key);
                      return (
                        <button
                          key={a.key}
                          type="button"
                          onClick={() => togglePerm(a.key)}
                          aria-pressed={on}
                          className={`flex items-center gap-2 px-2.5 py-2 rounded-lg text-left text-[12px] border transition ${
                            on
                              ? "bg-brand-redLight border-brand-red/40 text-ink font-semibold"
                              : "bg-white border-slate-200 text-slate-600 hover:border-slate-400"
                          }`}
                        >
                          <span
                            className={`w-4 h-4 rounded flex items-center justify-center flex-shrink-0 ${
                              on ? "bg-brand-red text-white" : "bg-slate-100"
                            }`}
                          >
                            {on && <Icon.Check size={11} stroke={2.6} />}
                          </span>
                          {a.label}
                        </button>
                      );
                    })}
                  </div>
                </div>
              );
            })}
          </div>
          <div className="text-[11px] text-slate-400 mt-2">
            Tip: leave <strong>&quot;See revenue, profit &amp; cash totals&quot;</strong> off to hide all
            money/profit figures from this user.
          </div>
        </div>
      )}

      {error && <div className="text-xs text-red-600 mt-3">{error}</div>}
      <div className="flex gap-2 mt-4">
        <Button onClick={save} disabled={isPending} variant="primary">
          {isPending ? "Saving…" : editing === "new" ? "Create user" : "Save changes"}
        </Button>
        <Button onClick={cancel} variant="ghost">
          Cancel
        </Button>
      </div>
    </Card>
  );

  return (
    <div className="space-y-3">
      {editing && form}

      {!editing && (
        <div className="flex justify-end">
          <Button onClick={startNew} variant="primary" size="sm">
            <Icon.Plus size={14} stroke={2.4} /> Add user
          </Button>
        </div>
      )}

      <div className="space-y-2">
        {users.map((u) => {
          const unrestricted = isFullAccess(u.role);
          return (
            <Card key={u.id} className="flex items-center gap-3">
              <div className="w-9 h-9 rounded-full bg-ink text-white flex items-center justify-center text-[13px] font-bold">
                {u.name.slice(0, 1).toUpperCase()}
              </div>
              <div className="flex-1 min-w-0">
                <div className="flex items-center gap-2">
                  <span className="text-[14px] font-bold text-ink truncate">{u.name}</span>
                  <Pill tone={unrestricted ? "dark" : "slate"}>{roleLabel(u.role)}</Pill>
                  {u.jobTitle && <Pill tone="slate">{u.jobTitle}</Pill>}
                  {!u.active && <Pill tone="red">disabled</Pill>}
                </div>
                <div className="text-[11px] text-slate-500 mt-0.5">
                  {unrestricted
                    ? "Full access"
                    : u.permissions.length === 0
                      ? "No areas yet"
                      : `${u.permissions.length} area${u.permissions.length === 1 ? "" : "s"}${
                          u.permissions.includes("revenue") ? " · sees revenue" : " · no revenue"
                        }`}
                  {u.payRate > 0
                    ? ` · ₹${u.payRate.toLocaleString("en-IN")} ${u.payType}`
                    : " · no salary set"}
                </div>
              </div>
              <button
                onClick={() => startEdit(u)}
                className="w-8 h-8 rounded-md hover:bg-slate-100 flex items-center justify-center text-slate-600"
                aria-label="Edit"
              >
                <Icon.Pencil size={15} />
              </button>
              <button
                onClick={() => remove(u)}
                className="w-8 h-8 rounded-md hover:bg-red-50 flex items-center justify-center text-red-600"
                aria-label="Delete"
              >
                <Icon.Trash size={15} />
              </button>
            </Card>
          );
        })}
      </div>
    </div>
  );
}
