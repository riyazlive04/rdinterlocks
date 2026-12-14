import { prisma } from "@/lib/db";
import { requireArea } from "@/lib/auth";
import { PageHeader } from "@/components/ui";
import { TipperForm } from "./form";
import { createTipperLoad } from "../actions";

export default async function NewTipperLoadPage() {
  await requireArea("tipper");
  const [tippers, vendors, sizes] = await Promise.all([
    prisma.tipper.findMany({
      where: { active: true },
      include: { vendor: true },
      orderBy: { name: "asc" },
    }),
    prisma.vendor.findMany({ where: { active: true }, orderBy: { name: "asc" } }),
    prisma.brickSize.findMany({ orderBy: { order: "asc" } }),
  ]);
  return (
    <>
      <PageHeader title="New tipper load" back="/tipper" />
      <TipperForm
        tippers={tippers.map((t) => ({
          id: t.id,
          name: t.name,
          ownership: t.ownership,
          vendorName: t.vendor?.name ?? null,
        }))}
        vendors={vendors.map((v) => ({ id: v.id, name: v.name }))}
        sizes={sizes.map((s) => ({ id: s.id, label: s.label }))}
        onSubmit={async (d) => {
          "use server";
          await createTipperLoad(d);
        }}
      />
    </>
  );
}
