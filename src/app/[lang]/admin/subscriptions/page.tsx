import { AdminEmptyState } from "@/components/admin/admin-cards";
import { getAdminGuilds } from "@/lib/admin-backoffice";
import Link from "next/link";
import { dashboardText } from "@/components/dashboard/messages";

type AdminGuild = Awaited<ReturnType<typeof getAdminGuilds>>["guilds"][number];

export default async function AdminSubscriptionsPage({ params }: { params: Promise<{ lang: string }> }) {
  const { lang } = await params;
  const t = (pt: string, en: string, es: string, ru: string, pl: string, tr: string) => dashboardText(lang, pt, en, es, ru, pl, tr);
  const { guilds } = await getAdminGuilds({ pageSize: 100 });
  const subscriptions = guilds.filter((guild: AdminGuild) => guild.plan);

  return (
    <div className="space-y-6 pb-16 lg:pb-0">
      <header>
        <p className="text-xs font-bold uppercase tracking-[0.2em] text-amber-300">Billing</p>
        <h1 className="mt-2 text-3xl font-bold text-white">{t("Assinaturas", "Subscriptions", "Suscripciones", "Подписки", "Subskrypcje", "Abonelikler")}</h1>
        <p className="mt-2 text-sm text-slate-400">{t("Assinaturas e trials ativos registrados no banco.", "Active subscriptions and trials registered in the database.", "Suscripciones y pruebas activas registradas en la base de datos.", "Активные подписки и пробные периоды в базе данных.", "Aktywne subskrypcje i okresy próbne w bazie danych.", "Veritabanındaki etkin abonelikler ve denemeler.")}</p>
      </header>
      {subscriptions.length === 0 ? (
        <AdminEmptyState
          title={t("Nenhuma assinatura ativa", "No active subscriptions", "Ninguna suscripción activa", "Нет активных подписок", "Brak aktywnych subskrypcji", "Etkin abonelik yok")}
          description={t("Trials e planos ativos aparecerão aqui.", "Active trials and plans will appear here.", "Las pruebas y planes activos aparecerán aquí.", "Здесь появятся активные планы и пробные периоды.", "Tutaj pojawią się aktywne plany i okresy próbne.", "Etkin planlar ve denemeler burada görünür.")}
        />
      ) : (
        <div className="overflow-hidden rounded-2xl border border-white/8 bg-[#11131a]">
          <table className="w-full text-left text-sm">
            <thead className="bg-white/[0.035] text-xs uppercase tracking-wide text-slate-500">
              <tr>
                <th className="px-5 py-4">{t("Servidor", "Server", "Servidor", "Сервер", "Serwer", "Sunucu")}</th>
                <th className="px-5 py-4">{t("Produto", "Product", "Producto", "Продукт", "Produkt", "Ürün")}</th>
                <th className="px-5 py-4">Status</th>
                <th className="px-5 py-4">{t("Validade", "Validity", "Vigencia", "Срок", "Ważność", "Geçerlilik")}</th>
              </tr>
            </thead>
            <tbody>
              {subscriptions.map((guild: AdminGuild) => (
                <tr key={guild.guildId} className="border-t border-white/6 text-slate-300">
                  <td className="px-5 py-4 font-semibold text-white"><Link className="hover:text-amber-200" href={`/admin/guilds/${guild.guildId}`}>{guild.guildName ?? guild.guildId}</Link></td>
                  <td className="px-5 py-4">{guild.plan}</td>
                  <td className="px-5 py-4"><span className="rounded-full bg-emerald-400/10 px-2 py-1 text-xs font-semibold text-emerald-200">{guild.subscriptionStatus}</span></td>
                  <td className="px-5 py-4 text-slate-400">{guild.validUntil ? new Date(guild.validUntil).toLocaleDateString(lang, { timeZone: "UTC" }) : "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
