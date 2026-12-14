import Link from "next/link";
import { prisma } from "@/lib/db";
import { requireAdmin } from "@/lib/auth";
import { PageHeader, Card } from "@/components/ui";
import { ALERT_LIMITS, parseAlertLimits, type AlertLimits } from "@/lib/alerts";
import { AlertLimitsForm } from "./form";
import { updateAlertLimits } from "../actions";

export default async function AlertLimitsPage() {
  await requireAdmin();
  const s = await prisma.settings.findUnique({ where: { id: "default" }, select: { alertLimits: true } });

  return (
    <>
      <PageHeader
        title="Alerts & limits"
        sub="When a limit is reached it shows as High risk on your dashboard, with a popup"
        back="/settings"
      />
      <Card className="mb-4">
        <div className="text-[12.5px] text-slate-600 leading-relaxed">
          Raw materials use each material&apos;s own minimum (reorder level) — set it in{" "}
          <Link href="/settings/material-stock" className="font-semibold text-brand-blue hover:underline">
            Settings → Material stock
          </Link>
          . Enter 0 to switch an alert off.
        </div>
      </Card>
      <AlertLimitsForm
        limits={ALERT_LIMITS.map((l) => ({ key: l.key, label: l.label, unit: l.unit }))}
        initial={parseAlertLimits(s?.alertLimits)}
        onSave={async (data) => {
          "use server";
          await updateAlertLimits(data as AlertLimits); // the action validates every key
        }}
      />
    </>
  );
}
