import { AdminGuildList } from "@/components/admin/admin-guild-list";
import { requireBotOwner } from "@/lib/admin-auth";
import { isLocale } from "@/config/i18n.config";

export const dynamic = "force-dynamic";

export default async function AdminGuildsPage({ params }: { params: Promise<{ lang: string }> }) {
  const { lang } = await params;
  await requireBotOwner();
  return <AdminGuildList language={isLocale(lang) ? lang : "en-US"} />;
}
