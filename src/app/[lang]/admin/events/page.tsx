import { AdminEmptyState } from "@/components/admin/admin-cards";
import { dashboardText } from "@/components/dashboard/messages";
import { isLocale } from "@/config/i18n.config";
import { requireBotOwner } from "@/lib/admin-auth";
import { getAdminRecentEvents } from "@/lib/admin-backoffice";
import { CalendarDays, ChevronDown, Clock3, Coins, Landmark, Users, Wallet } from "lucide-react";
import Image from "next/image";

export const dynamic = "force-dynamic";

export default async function AdminEventsPage({ params }: { params: Promise<{ lang: string }> }) {
  await requireBotOwner();
  const { lang } = await params;
  const language = isLocale(lang) ? lang : "en-US";
  const t = (pt: string, en: string, es: string, ru: string, pl: string, tr: string) => dashboardText(language, pt, en, es, ru, pl, tr);
  const events = await getAdminRecentEvents();
  const locale = language;
  const date = (value: Date) => `${new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short", timeZone: "UTC" }).format(value)} · ${t("horário UTC", "UTC time", "hora UTC", "время UTC", "czas UTC", "UTC saati")}`;
  const silver = (value: string | null) => {
    if (value === null || !/^-?\d+$/.test(value)) return t("Não registrado", "Not recorded", "No registrado", "Не записано", "Nie zapisano", "Kaydedilmedi");
    const exact = BigInt(value);
    return <span className="inline-flex items-center gap-1.5"><span>{new Intl.NumberFormat(locale, { maximumFractionDigits: 0 }).format(exact)}</span><Image src="/images/silver-coins.png" alt={t("Pratas", "Silver", "Plata", "Серебро", "Srebro", "Gümüş")} width={20} height={20} className="h-5 w-5 object-contain" /></span>;
  };
  const duration = (ms: number | null, hasStarted: boolean) => {
    if (!hasStarted) return t("Não iniciado", "Not started", "No iniciado", "Не началось", "Nierozpoczęte", "Başlamadı");
    if (ms === null) return t("Duração indisponível", "Duration unavailable", "Duración no disponible", "Длительность недоступна", "Czas niedostępny", "Süre kullanılamıyor");
    const mins = Math.floor(Math.max(0, ms) / 60_000);
    return `${Math.floor(mins / 60)} h ${mins % 60} min`;
  };
  const status = (value: string) => value === "pending"
    ? t("Aguardando", "Waiting", "En espera", "Ожидает", "Oczekuje", "Bekliyor")
    : value === "started"
      ? t("Em andamento", "In progress", "En curso", "В процессе", "W toku", "Devam ediyor")
      : value === "closed"
        ? t("Concluído", "Completed", "Completado", "Завершено", "Zakończone", "Tamamlandı")
        : t("Finalizado", "Finished", "Finalizado", "Завершено", "Zakończone", "Tamamlandı");

  return <div className="space-y-6 pb-20 lg:pb-0">
    <header className="rounded-3xl border border-amber-300/10 bg-gradient-to-br from-amber-400/[0.09] via-[#11131a] to-violet-500/[0.06] p-6 sm:p-8">
      <div className="flex items-start gap-4"><span className="rounded-2xl border border-amber-300/20 bg-amber-300/10 p-3 text-amber-200"><CalendarDays className="h-6 w-6" /></span><div><p className="text-xs font-bold uppercase tracking-[0.18em] text-amber-300">{t("Visão global", "Global view", "Vista global", "Общий обзор", "Widok globalny", "Genel görünüm")}</p><h1 className="mt-2 text-3xl font-bold text-white">{t("Eventos", "Events", "Eventos", "События", "Wydarzenia", "Etkinlikler")}</h1><p className="mt-2 max-w-2xl text-sm leading-6 text-slate-400">{t("Acompanhe os 20 eventos mais recentes de todas as guilds, com status, participantes e loot registrado.", "Follow the 20 latest events across all guilds, including status, participants, and recorded loot.", "Consulta los 20 eventos más recientes de todos los gremios, con estado, participantes y botín registrado.", "Следите за 20 последними событиями всех гильдий: статус, участники и записанная добыча.", "Śledź 20 najnowszych wydarzeń wszystkich gildii: status, uczestnicy i zapisane łupy.", "Tüm loncalardaki en son 20 etkinliği durum, katılımcı ve kayıtlı ganimetle izleyin.")}</p></div></div>
      <div className="mt-6 flex flex-wrap gap-2 text-xs"><span className="rounded-full border border-white/10 bg-black/20 px-3 py-1.5 text-slate-300">{events.length} / 20 {t("eventos", "events", "eventos", "событий", "wydarzeń", "etkinlik")}</span><span className="rounded-full border border-emerald-300/15 bg-emerald-300/[0.06] px-3 py-1.5 text-emerald-200">{t("Atualizado ao abrir", "Updated on page load", "Actualizado al abrir", "Обновляется при открытии", "Aktualizacja przy otwarciu", "Sayfa açıldığında güncellenir")}</span></div>
    </header>

    {!events.length ? <AdminEmptyState title={t("Nenhum evento encontrado", "No events found", "No se encontraron eventos", "События не найдены", "Nie znaleziono wydarzeń", "Etkinlik bulunamadı")} description={t("Quando houver eventos registrados, eles aparecerão aqui.", "Recorded events will appear here.", "Los eventos registrados aparecerán aquí.", "Зарегистрированные события появятся здесь.", "Zarejestrowane wydarzenia pojawią się tutaj.", "Kaydedilen etkinlikler burada görünür.")} /> : <section aria-label={t("Eventos recentes", "Recent events", "Eventos recientes", "Последние события", "Ostatnie wydarzenia", "Son etkinlikler")} className="space-y-3">
      {events.map((event) => {
        const hasFinancialSnapshot = event.status === "closed" && event.guildFeeValue !== null && event.sellerFeeValue !== null;
        const total = hasFinancialSnapshot ? event.totalValue : null;
        const fee = hasFinancialSnapshot ? (BigInt(event.guildFeeValue!) + BigInt(event.sellerFeeValue!)).toString() : null;
        const distributedValue = hasFinancialSnapshot ? event.participants.reduce<bigint | null>((sum, p) => {
          if (sum === null || !/^-?\d+$/.test(p.valueEvent)) return null;
          const exactValue = BigInt(p.valueEvent);
          if (!Number.isSafeInteger(Number(p.valueEvent)) || BigInt(Number(p.valueEvent)) !== exactValue) return null;
          return sum + exactValue;
        }, BigInt(0)) : null;
        const distributed = distributedValue?.toString() ?? null;
        return <article key={event.id} className="overflow-hidden rounded-2xl border border-violet-300/10 bg-[#10111a] shadow-[0_16px_50px_rgba(0,0,0,0.2)] transition hover:border-violet-300/20">
          <header className="flex flex-col gap-4 border-b border-white/[0.07] bg-gradient-to-r from-violet-500/[0.10] via-transparent to-amber-300/[0.04] px-4 py-4 sm:flex-row sm:items-center sm:justify-between sm:px-5">
            <div className="flex min-w-0 items-start gap-3">
              <span className="mt-0.5 rounded-xl border border-violet-300/15 bg-violet-400/10 p-2.5 text-violet-200"><CalendarDays className="h-4 w-4" /></span>
              <div className="min-w-0"><p className="truncate text-xs font-semibold text-violet-200">{event.guildName || event.guildId}</p><h2 className="mt-1 truncate text-lg font-bold text-white">{event.eventName}</h2><p className="mt-1 font-mono text-[10px] text-slate-500">{event.guildId}</p></div>
            </div>
            <div className="flex flex-wrap items-center gap-2 sm:justify-end">
              <span className={`inline-flex items-center gap-2 rounded-full border px-3 py-1.5 text-xs font-bold ${event.status === "started" ? "border-emerald-300/20 bg-emerald-300/10 text-emerald-200" : event.status === "pending" ? "border-amber-300/20 bg-amber-300/10 text-amber-100" : "border-slate-300/10 bg-white/[0.04] text-slate-300"}`}><span className={`h-1.5 w-1.5 rounded-full ${event.status === "started" ? "bg-emerald-300" : event.status === "pending" ? "bg-amber-300" : "bg-slate-400"}`} />{status(event.status)}</span>
              <span className="inline-flex items-center gap-1.5 rounded-full border border-white/[0.07] bg-black/20 px-3 py-1.5 text-xs text-slate-400"><CalendarDays className="h-3.5 w-3.5 text-slate-500" />{date(event.createdAt)}</span>
            </div>
          </header>

          <div className="p-4 sm:p-5">
            <div className="grid grid-cols-2 gap-2.5 xl:grid-cols-4">
              <Metric icon={<Users className="h-4 w-4" />} tone="violet" label={t("Pessoas", "People", "Personas", "Участники", "Osoby", "Kişi")} value={String(event.participants.length)} />
              <Metric icon={<Clock3 className="h-4 w-4" />} tone="sky" label={t("Duração", "Duration", "Duración", "Длительность", "Czas", "Süre")} value={duration(event.durationMs, event.startTime !== null)} />
              <Metric icon={<Coins className="h-4 w-4" />} tone="amber" label={t("Loot bruto", "Gross loot", "Botín bruto", "Общая добыча", "Łupy brutto", "Brüt ganimet")} value={silver(total)} />
              <Metric icon={<Wallet className="h-4 w-4" />} tone="emerald" label={t("Distribuído", "Distributed", "Distribuido", "Распределено", "Rozdzielono", "Dağıtılan")} value={silver(distributed)} />
            </div>

            <section className="mt-4 rounded-xl border border-white/[0.07] bg-black/15 p-4 sm:p-5" aria-label={t("Resumo financeiro", "Financial summary", "Resumen financiero", "Финансовая сводка", "Podsumowanie finansowe", "Finansal özet")}>
              <div className="mb-3 flex items-center gap-2"><Landmark className="h-4 w-4 text-violet-300" /><h3 className="text-xs font-bold uppercase tracking-[0.14em] text-slate-400">{t("Resumo financeiro", "Financial summary", "Resumen financiero", "Финансовая сводка", "Podsumowanie finansowe", "Finansal özet")}</h3></div>
              <div className="grid gap-2.5 sm:grid-cols-3"><Detail label={t("Loot bruto", "Gross loot", "Botín bruto", "Общая добыча", "Łupy brutto", "Brüt ganimet")} value={silver(total)} /><Detail label={t("Taxa da guild", "Guild fee", "Tasa del gremio", "Комиссия гильдии", "Opłata gildii", "Lonca ücreti")} value={silver(hasFinancialSnapshot ? event.guildFeeValue : null)} /><Detail label={t("Taxa do vendedor", "Seller fee", "Tasa del vendedor", "Комиссия продавца", "Opłata sprzedawcy", "Satıcı ücreti")} value={silver(hasFinancialSnapshot ? event.sellerFeeValue : null)} /></div>
            </section>

            <details className="group mt-4 overflow-hidden rounded-xl border border-violet-300/10 bg-violet-400/[0.035] open:border-violet-300/20">
              <summary className="flex cursor-pointer list-none items-center justify-between gap-3 px-4 py-3.5 outline-none transition hover:bg-white/[0.025] focus-visible:ring-2 focus-visible:ring-violet-300/60 [&::-webkit-details-marker]:hidden">
                <span className="flex min-w-0 items-center gap-2.5"><Users className="h-4 w-4 shrink-0 text-violet-300" /><span className="truncate text-sm font-semibold text-slate-200">{t("Participantes", "Participants", "Participantes", "Участники", "Uczestnicy", "Katılımcılar")}</span><span className="rounded-full bg-white/[0.07] px-2 py-0.5 text-xs tabular-nums text-slate-400">{event.participants.length}</span></span>
                <ChevronDown className="h-4 w-4 shrink-0 text-slate-500 transition group-open:rotate-180" />
              </summary>
              {event.participants.length > 0 ? <div className="overflow-x-auto border-t border-white/[0.07]"><table className="w-full min-w-[560px] text-left text-sm"><thead className="bg-black/15 text-[10px] uppercase tracking-wider text-slate-500"><tr><th className="px-4 py-3">{t("Discord ID", "Discord ID", "ID de Discord", "ID Discord", "ID Discord", "Discord ID")}</th><th className="px-4 py-3">{t("Participação", "Share", "Participación", "Участие", "Udział", "Katılım")}</th><th className="px-4 py-3">{t("Tempo", "Time", "Tiempo", "Время", "Czas", "Süre")}</th><th className="px-4 py-3">{t("Valor recebido", "Amount received", "Importe recibido", "Получено", "Otrzymana kwota", "Alınan tutar")}</th></tr></thead><tbody className="divide-y divide-white/[0.06]">{event.participants.map((p) => <tr key={p.userId} className="text-slate-300"><td className="px-4 py-3 font-mono text-xs text-white">{p.userId}</td><td className="px-4 py-3">{new Intl.NumberFormat(locale, { maximumFractionDigits: 2 }).format(p.percentage)}%</td><td className="px-4 py-3">{duration(p.totalTime, true)}</td><td className="px-4 py-3">{silver(hasFinancialSnapshot ? p.valueEvent : null)}</td></tr>)}</tbody></table></div> : <p className="border-t border-white/[0.07] px-4 py-4 text-sm text-slate-500">{t("Nenhum participante registrado.", "No participants recorded.", "No hay participantes registrados.", "Участники не записаны.", "Nie zapisano uczestników.", "Kayıtlı katılımcı yok.")}</p>}
            </details>
          </div>
        </article>;
      })}
    </section>}
  </div>;
}

function Metric({ icon, tone, label, value }: { icon: React.ReactNode; tone: "violet" | "sky" | "amber" | "emerald"; label: string; value: React.ReactNode }) {
  const tones = { violet: "text-violet-300 bg-violet-300/10", sky: "text-sky-300 bg-sky-300/10", amber: "text-amber-300 bg-amber-300/10", emerald: "text-emerald-300 bg-emerald-300/10" };
  return <div className="min-w-0 rounded-xl border border-white/[0.07] bg-[#151621] p-3.5 sm:p-4"><div className="flex items-center gap-2"><span className={`rounded-lg p-1.5 ${tones[tone]}`}>{icon}</span><p className="truncate text-[10px] font-semibold uppercase tracking-wider text-slate-500">{label}</p></div><p className="mt-3 truncate text-base font-bold text-slate-100 sm:text-lg">{value}</p></div>;
}

function Detail({ label, value }: { label: string; value: React.ReactNode }) {
  return <div className="rounded-lg border border-white/[0.06] bg-white/[0.02] px-3.5 py-3"><p className="text-[10px] font-semibold uppercase tracking-wider text-slate-500">{label}</p><p className="mt-1.5 text-sm font-semibold text-slate-200">{value}</p></div>;
}
