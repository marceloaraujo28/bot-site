import { AdminEmptyState } from "@/components/admin/admin-cards";
import { getAdminRecentAuditLogs } from "@/lib/admin-backoffice";
import { dashboardText } from "@/components/dashboard/messages";

type AdminAuditEntry = Awaited<ReturnType<typeof getAdminRecentAuditLogs>>[number];

export default async function AdminAuditPage({ params }: { params: Promise<{ lang: string }> }) {
  const { lang } = await params;
  const t = (pt: string, en: string, es: string, ru: string, pl: string, tr: string) => dashboardText(lang, pt, en, es, ru, pl, tr);
  const entries = await getAdminRecentAuditLogs();

  return (
    <div className="space-y-6 pb-16 lg:pb-0">
      <header>
        <p className="text-xs font-bold uppercase tracking-[0.2em] text-amber-300">{t("Segurança", "Security", "Seguridad", "Безопасность", "Bezpieczeństwo", "Güvenlik")}</p>
        <h1 className="mt-2 text-3xl font-bold text-white">{t("Auditoria", "Audit log", "Auditoría", "Журнал аудита", "Dziennik audytu", "Denetim kaydı")}</h1>
        <p className="mt-2 text-sm text-slate-400">
          {t("Todas as alterações manuais de planos ficam registradas com autor, motivo e estado anterior/posterior.", "All manual plan changes are recorded with actor, reason and before/after state.", "Los cambios manuales de planes registran autor, motivo y estado anterior y posterior.", "Ручные изменения планов сохраняются с автором, причиной и состоянием до и после.", "Ręczne zmiany planów są zapisywane z autorem, powodem oraz stanem przed i po.", "Manuel plan değişiklikleri yapan kişi, neden ve önceki/sonraki durum ile kaydedilir.")}
        </p>
      </header>
      {entries.length === 0 ? (
        <AdminEmptyState
          title={t("Nenhuma ação administrativa registrada", "No administrative actions recorded", "No hay acciones administrativas registradas", "Административных действий не записано", "Nie zapisano działań administratora", "Kayıtlı yönetici işlemi yok")}
          description={t("Concessões, extensões, trocas e revogações manuais aparecerão aqui.", "Manual grants, extensions, changes and revocations will appear here.", "Aquí aparecerán las concesiones, extensiones, cambios y revocaciones manuales.", "Здесь появятся ручные назначения, продления, изменения и отмены.", "Tutaj pojawią się ręczne przyznania, przedłużenia, zmiany i cofnięcia.", "Manuel verme, uzatma, değiştirme ve iptaller burada görünür.")}
        />
      ) : (
        <div className="overflow-hidden rounded-2xl border border-white/8 bg-[#11131a]">
          <table className="w-full text-left text-sm">
            <thead className="bg-white/[0.035] text-xs uppercase tracking-wide text-slate-500">
              <tr>
                <th className="px-5 py-4">{t("Quando", "When", "Cuándo", "Когда", "Kiedy", "Zaman")}</th>
                <th className="px-5 py-4">{t("Ação", "Action", "Acción", "Действие", "Działanie", "İşlem")}</th>
                <th className="px-5 py-4">{t("Servidor", "Server", "Servidor", "Сервер", "Serwer", "Sunucu")}</th>
                <th className="px-5 py-4">{t("Motivo", "Reason", "Motivo", "Причина", "Powód", "Neden")}</th>
              </tr>
            </thead>
            <tbody>
              {entries.map((entry: AdminAuditEntry, index: number) => (
                <tr key={`${entry.createdAt}-${index}`} className="border-t border-white/6 text-slate-300">
                  <td className="whitespace-nowrap px-5 py-4 text-slate-400">{new Date(entry.createdAt).toLocaleString(lang, { timeZone: "UTC" })} UTC</td>
                  <td className="px-5 py-4 font-semibold text-amber-100">{entry.action}</td>
                  <td className="px-5 py-4 font-mono text-xs">{entry.targetGuildId ?? "—"}</td>
                  <td className="max-w-md px-5 py-4 text-slate-400">{entry.reason}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
