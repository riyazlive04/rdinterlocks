import { prisma } from "@/lib/db";
import { requireAdmin } from "@/lib/auth";
import { PageHeader } from "@/components/ui";
import { deleteWaAutoReply, saveWaAutoReply } from "../actions";
import { AutoReplyList } from "./auto-reply-list";

export default async function WaAutoRepliesPage() {
  await requireAdmin();
  const rules = await prisma.waAutoReply.findMany({ orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }] });
  return (
    <>
      <PageHeader
        title="Chatbot replies"
        sub="Instant answers when a customer messages on WhatsApp. Keyword rules are checked top to bottom; an 'any message' rule answers everything else."
        back="/whatsapp"
      />
      <AutoReplyList
        rules={rules.map((r) => ({
          id: r.id,
          name: r.name,
          matchType: r.matchType as "contains" | "exact" | "any",
          keywords: r.keywords,
          replyText: r.replyText,
          active: r.active,
          sortOrder: r.sortOrder,
        }))}
        webhookConfigured={!!process.env.WASI_WEBHOOK_SECRET}
        onSave={saveWaAutoReply}
        onDelete={deleteWaAutoReply}
      />
    </>
  );
}
