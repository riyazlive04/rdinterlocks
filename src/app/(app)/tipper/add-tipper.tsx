"use client";
import { useState, useTransition } from "react";
import { Button, Field, Input, Select } from "@/components/ui";
import { addTipper } from "./actions";

export type NewTipper = Awaited<ReturnType<typeof addTipper>>;

// Inline "add a vehicle" for the screens that record loads, so a new lorry can
// be picked straight away instead of a trip to Settings.
export function AddTipperInline({
  vendors,
  existingNames,
  onAdded,
}: {
  vendors: Array<{ id: string; name: string }>;
  existingNames: string[];
  onAdded: (t: NewTipper) => void;
}) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [plate, setPlate] = useState("");
  const [ownership, setOwnership] = useState<"own" | "vendor">("own");
  const [vendorId, setVendorId] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();

  if (!open) {
    return (
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="text-[12px] font-semibold text-brand-blue underline mt-1"
      >
        + Add tipper / lorry
      </button>
    );
  }

  const save = () => {
    setError(null);
    const n = name.trim();
    if (!n) return setError("Enter the vehicle name");
    if (existingNames.some((x) => x.toLowerCase() === n.toLowerCase()))
      return setError(`"${n}" is already in the list`);
    if (ownership === "vendor" && !vendorId) return setError("Pick the vendor who owns it");
    startTransition(async () => {
      try {
        const t = await addTipper({
          name: n,
          plate: plate.trim() || undefined,
          ownership,
          vendorId: ownership === "vendor" ? vendorId : undefined,
        });
        onAdded(t);
        setName("");
        setPlate("");
        setOpen(false);
      } catch (e) {
        setError(e instanceof Error ? e.message : "Could not add the vehicle");
      }
    });
  };

  return (
    <div className="mt-2 p-3 rounded-lg border border-slate-200 bg-slate-50 grid sm:grid-cols-2 gap-2">
      <Field label="Vehicle name">
        <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="Mohan lorry" autoFocus />
      </Field>
      <Field label="Plate (optional)">
        <Input value={plate} onChange={(e) => setPlate(e.target.value)} placeholder="TN 52 AB 1234" />
      </Field>
      <Field label="Owner">
        <Select value={ownership} onChange={(e) => setOwnership(e.target.value as "own" | "vendor")}>
          <option value="own">Own (RD)</option>
          <option value="vendor">Vendor (rented)</option>
        </Select>
      </Field>
      {ownership === "vendor" && (
        <Field label="Vendor">
          <Select value={vendorId} onChange={(e) => setVendorId(e.target.value)}>
            <option value="">- pick vendor -</option>
            {vendors.map((v) => (
              <option key={v.id} value={v.id}>
                {v.name}
              </option>
            ))}
          </Select>
        </Field>
      )}
      {error && (
        <div role="alert" className="text-xs text-red-600 sm:col-span-2">
          {error}
        </div>
      )}
      <div className="flex gap-2 sm:col-span-2">
        <Button onClick={save} disabled={isPending} variant="primary" size="sm">
          {isPending ? "Adding…" : "Add vehicle"}
        </Button>
        <Button onClick={() => setOpen(false)} variant="ghost" size="sm">
          Cancel
        </Button>
      </div>
    </div>
  );
}
