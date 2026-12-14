/**
 * Tipper lists — a vehicle added once must show on every screen that records a
 * load (/tipper/new, /loading/new) and on AVM if it is vendor-owned.
 *
 * Owner report: new lorries showed in AVM but not in the tipper / loading
 * pickers. They had been added as Vendors (Settings > Vendors), which AVM's
 * vendor dropdown lists, while the pickers list Tipper rows. These cases pin
 * the rule the pickers share: every active Tipper, ordered by name.
 *
 * The queries below copy the ones in the page files; keep them in step.
 * Creates its own rows and deletes them. Local DB only.
 *
 * Run: npx tsx scripts/e2e/run-tipper-lists.ts
 */
import { tc, ok, eq, run } from "./harness";
import { prisma } from "@/lib/db";

const url = process.env.DATABASE_URL ?? "";
if (!/@(127\.0\.0\.1|localhost)[:/]/.test(url)) {
  console.error("REFUSING TO RUN: DATABASE_URL is not local.");
  process.exit(1);
}

// src/app/(app)/tipper/new/page.tsx
const tipperNewList = () =>
  prisma.tipper.findMany({ where: { active: true }, include: { vendor: true }, orderBy: { name: "asc" } });
// src/app/(app)/loading/new/page.tsx
const loadingNewList = tipperNewList;
// src/app/(app)/avm/page.tsx (payment form shows vendor-owned ones)
const avmList = async () =>
  (await prisma.tipper.findMany({ where: { active: true }, orderBy: { name: "asc" } })).filter(
    (t) => t.ownership !== "own"
  );

const created: string[] = [];

run("tipper lists", [
  tc("TL-1", "a new own lorry shows on /tipper/new and /loading/new, sorted by name", async () => {
    const t = await prisma.tipper.create({ data: { name: "TN 52 Lorry", ownership: "own" } });
    created.push(t.id);
    for (const [label, q] of [
      ["tipper/new", tipperNewList],
      ["loading/new", loadingNewList],
    ] as const) {
      const names = (await q()).map((x) => x.name);
      ok(`${label} lists it`, names.includes("TN 52 Lorry"), names.join(", "));
      eq(`${label} sorted`, names, [...names].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)));
    }
    ok("AVM skips own vehicles", !(await avmList()).some((x) => x.id === t.id));
  }),
  tc("TL-2", "a new vendor lorry shows in all three lists with its vendor name", async () => {
    const v = await prisma.vendor.findFirst({ where: { active: true } });
    if (!v) throw new Error("seed has no vendor");
    const t = await prisma.tipper.create({ data: { name: "Test Vendor Lorry", ownership: "vendor", vendorId: v.id } });
    created.push(t.id);
    const row = (await tipperNewList()).find((x) => x.id === t.id);
    eq("tipper/new labels vendor", row?.vendor?.name, v.name);
    ok("loading/new lists it", (await loadingNewList()).some((x) => x.id === t.id));
    ok("AVM lists it", (await avmList()).some((x) => x.id === t.id));
  }),
  tc("TL-3", "a deactivated vehicle drops off every picker", async () => {
    await prisma.tipper.update({ where: { id: created[0] }, data: { active: false } });
    ok("gone from tipper/new", !(await tipperNewList()).some((x) => x.id === created[0]));
  }),
]).finally(async () => {
  await prisma.tipper.deleteMany({ where: { id: { in: created } } });
  await prisma.$disconnect();
});
