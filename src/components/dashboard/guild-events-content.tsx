"use client";

import { useDashboardGuild } from "@/components/dashboard/dashboard-guild-context";
import { dashboardText } from "@/components/dashboard/messages";
import Image from "next/image";
import { CalendarDays, ChevronDown, ChevronUp, Clock3, Coins, Users } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";

type Participant = {
  userId: string;
  percentage: number;
  totalTime: number;
  valueEvent: number;
  status: "participating" | "left" | "waiting" | "completed";
};

type EventHistoryItem = {
  id: number;
  eventName: string;
  status: string;
  createdAt: string;
  startTime: string | null;
  endTime: string | null;
  durationMs: number | null;
  totalValue: string | null;
  guildFeeValue: string | null;
  sellerFeeValue: string | null;
  participants: Participant[];
};

export function GuildEventsContent() {
  const { guild, language } = useDashboardGuild();
  const t = (pt: string, en: string, es: string, ru: string, pl: string, tr: string) =>
    dashboardText(language, pt, en, es, ru, pl, tr);
  const [events, setEvents] = useState<EventHistoryItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [expanded, setExpanded] = useState<number | null>(null);

  useEffect(() => {
    const controller = new AbortController();

    fetch(`/api/dashboard/guilds/${encodeURIComponent(guild.id)}/events`, {
      cache: "no-store",
      signal: controller.signal,
    })
      .then(async (response) => {
        if (!response.ok) throw new Error("events_unavailable");
        return (await response.json()) as { events: EventHistoryItem[] };
      })
      .then((data) => setEvents(data.events))
      .catch((error: unknown) => {
        if (!(error instanceof Error && error.name === "AbortError")) setFailed(true);
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });

    return () => controller.abort();
  }, [guild.id]);

  const formatSilver = (value: string | number | bigint | null): ReactNode => {
    if (value === null || value === undefined) {
      return t("Não registrado", "Not recorded", "No registrado", "Не записано", "Nie zapisano", "Kaydedilmedi");
    }
    let exactValue: bigint;
    try {
      if (typeof value === "bigint") exactValue = value;
      else if (typeof value === "number" && Number.isSafeInteger(value)) exactValue = BigInt(value);
      else if (typeof value === "string" && /^-?\d+$/.test(value)) exactValue = BigInt(value);
      else return t("Não registrado", "Not recorded", "No registrado", "Не записано", "Nie zapisano", "Kaydedilmedi");
    } catch {
      return t("Não registrado", "Not recorded", "No registrado", "Не записано", "Nie zapisano", "Kaydedilmedi");
    }
    const locale = language === "pt-BR" || language === "es-ES" || language === "ru" || language === "pl" || language === "tr" ? language : "en-US";
    const silver = t("Pratas", "Silver", "Plata", "Серебро", "Srebro", "Gümüş");
    return <span className="inline-flex items-center gap-1.5 whitespace-nowrap" aria-label={`${new Intl.NumberFormat(locale, { maximumFractionDigits: 0 }).format(exactValue)} ${silver}`}>
      <span aria-hidden="true">{new Intl.NumberFormat(locale, { maximumFractionDigits: 0 }).format(exactValue)}</span>
      <Image src="/images/silver-coins.png" alt={silver} title={silver} width={22} height={22} className="h-[22px] w-[22px] shrink-0 object-contain drop-shadow-[0_0_3px_rgba(226,232,240,0.55)]" />
    </span>;
  };

  const formatDuration = (durationMs: number | null) => {
    if (durationMs === null || !Number.isFinite(durationMs)) {
      return t("Ainda não iniciado", "Not started", "Aún no iniciado", "Ещё не началось", "Jeszcze nierozpoczęte", "Henüz başlamadı");
    }
    const totalMinutes = Math.floor(Math.max(0, durationMs) / 60_000);
    const days = Math.floor(totalMinutes / 1_440);
    const hours = Math.floor((totalMinutes % 1_440) / 60);
    const minutes = totalMinutes % 60;
    return days > 0
      ? t(`${days} d ${hours} h ${minutes} min`, `${days} d ${hours} h ${minutes} min`, `${days} d ${hours} h ${minutes} min`, `${days} д ${hours} ч ${minutes} мин`, `${days} d ${hours} godz. ${minutes} min`, `${days} g ${hours} sa ${minutes} dk`)
      : `${hours} h ${minutes} min`;
  };

  const formatParticipantTime = (timeMs: number) => {
    const minutes = Math.floor(Math.max(0, timeMs) / 60_000);
    const hours = Math.floor(minutes / 60);
    const remaining = minutes % 60;
    return `${hours} h ${remaining} min`;
  };

  const eventStatus = (status: string) => {
    if (status === "pending") return t("Aguardando início", "Waiting to start", "Esperando el inicio", "Ожидает начала", "Oczekuje na rozpoczęcie", "Başlaması bekleniyor");
    if (status === "started") return t("Em andamento", "In progress", "En curso", "В процессе", "W toku", "Devam ediyor");
    if (status === "finished") return t("Finalizado", "Finished", "Finalizado", "Завершено", "Zakończone", "Tamamlandı");
    return t("Concluído", "Completed", "Completado", "Завершено", "Zakończone", "Tamamlandı");
  };

  const participantStatus = (status: Participant["status"]) => {
    if (status === "participating") return t("Participando", "Participating", "Participando", "Участвует", "Uczestniczy", "Katılıyor");
    if (status === "left") return t("Saiu", "Left", "Salió", "Вышел", "Opuścił", "Ayrıldı");
    if (status === "waiting") return t("Aguardando início", "Waiting to start", "Esperando el inicio", "Ожидает начала", "Oczekuje na rozpoczęcie", "Başlaması bekleniyor");
    return t("Concluído", "Completed", "Completado", "Завершено", "Zakończone", "Tamamlandı");
  };

  const formatDate = (value: string) => {
    const locale = language === "pt-BR" || language === "es-ES" || language === "ru" || language === "pl" || language === "tr" ? language : "en-US";
    return new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" }).format(new Date(value));
  };

  return (
    <div>
      <p className="text-xs font-bold uppercase tracking-[0.18em] text-violet-300">{t("Histórico", "History", "Historial", "История", "Historia", "Geçmiş")}</p>
      <h1 className="mt-2 text-3xl font-bold tracking-tight text-white sm:text-4xl">{t("Eventos", "Events", "Eventos", "События", "Wydarzenia", "Etkinlikler")}</h1>
      <p className="mt-3 max-w-2xl text-slate-400">{t("Veja os 10 eventos mais recentes, valores registrados e o tempo acumulado dos participantes.", "Review the 10 latest events, recorded values, and participants’ accumulated time.", "Consulta los 10 eventos más recientes, los valores registrados y el tiempo acumulado de los participantes.", "Просматривайте 10 последних событий, записанные суммы и накопленное время участников.", "Sprawdź 10 ostatnich wydarzeń, zapisane kwoty i łączny czas uczestników.", "Son 10 etkinliği, kaydedilen değerleri ve katılımcıların toplam süresini görüntüleyin.")}</p>

      {loading && <div className="mt-8 animate-pulse space-y-4" aria-label={t("Carregando eventos", "Loading events", "Cargando eventos", "Загрузка событий", "Ładowanie wydarzeń", "Etkinlikler yükleniyor")}>
        {[0, 1, 2].map((item) => <div key={item} className="h-36 rounded-2xl border border-white/10 bg-white/[0.035]" />)}
      </div>}
      {!loading && failed && <div role="alert" className="mt-8 rounded-2xl border border-rose-400/20 bg-rose-400/[0.06] p-5 text-sm text-rose-100">{t("Não foi possível carregar os eventos. Atualize a página para tentar novamente.", "Events could not be loaded. Refresh the page to try again.", "No se pudieron cargar los eventos. Actualiza la página para volver a intentarlo.", "Не удалось загрузить события. Обновите страницу и попробуйте снова.", "Nie udało się wczytać wydarzeń. Odśwież stronę i spróbuj ponownie.", "Etkinlikler yüklenemedi. Tekrar denemek için sayfayı yenileyin.")}</div>}
      {!loading && !failed && events.length === 0 && <div className="mt-8 rounded-2xl border border-white/10 bg-white/[0.025] p-8 text-center">
        <CalendarDays className="mx-auto h-8 w-8 text-violet-300" />
        <p className="mt-3 font-semibold text-white">{t("Nenhum evento encontrado", "No events found", "No se encontraron eventos", "События не найдены", "Nie znaleziono wydarzeń", "Etkinlik bulunamadı")}</p>
        <p className="mt-1 text-sm text-slate-400">{t("Os eventos criados nesta guild aparecerão aqui.", "Events created in this guild will appear here.", "Los eventos creados en este servidor aparecerán aquí.", "События, созданные на этом сервере, появятся здесь.", "Wydarzenia utworzone na tym serwerze pojawią się tutaj.", "Bu sunucuda oluşturulan etkinlikler burada görünür.")}</p>
      </div>}

      {!loading && !failed && events.length > 0 && <div className="mt-8 space-y-4">
        {events.map((event) => {
          const isExpanded = expanded === event.id;
          const financialConfirmed = event.status === "closed";
          const hasFinancialSnapshot = financialConfirmed && event.guildFeeValue !== null && event.sellerFeeValue !== null;
          const guildFeeValue = hasFinancialSnapshot ? event.guildFeeValue : null;
          const sellerFeeValue = hasFinancialSnapshot ? event.sellerFeeValue : null;
          const grossTotal = hasFinancialSnapshot ? event.totalValue : null;
          const distributedValue = hasFinancialSnapshot
            ? event.participants.reduce((sum, participant) => sum + BigInt(Number.isSafeInteger(participant.valueEvent) ? participant.valueEvent : 0), BigInt(0))
            : null;
          const taxTotal = hasFinancialSnapshot
            ? BigInt(guildFeeValue!) + BigInt(sellerFeeValue!)
            : null;
          return <article key={event.id} className="overflow-hidden rounded-2xl border border-white/10 bg-white/[0.025]">
            <div className="p-5 sm:p-6">
              <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <h2 className="text-lg font-bold text-white">{event.eventName}</h2>
                    <span className={`rounded-full px-2.5 py-1 text-xs font-bold ${event.status === "started" ? "bg-emerald-400/10 text-emerald-200" : event.status === "pending" ? "bg-amber-400/10 text-amber-200" : "bg-slate-400/10 text-slate-300"}`}>{eventStatus(event.status)}</span>
                  </div>
                  <p className="mt-1 text-xs text-slate-500">{formatDate(event.createdAt)}</p>
                </div>
                <div className="grid grid-cols-2 gap-x-6 gap-y-3 text-sm sm:min-w-[330px]">
                  <div><p className="text-xs text-slate-500">{t("Duração", "Duration", "Duración", "Длительность", "Czas trwania", "Süre")}</p><p className="mt-1 flex items-center gap-1.5 font-semibold text-slate-200"><Clock3 className="h-3.5 w-3.5 text-violet-300" />{event.status === "started" ? formatDuration(event.durationMs) : event.startTime ? formatDuration(event.durationMs) : t("Não iniciado", "Not started", "No iniciado", "Не началось", "Nierozpoczęte", "Başlamadı")}</p></div>
                  <div><p className="text-xs text-slate-500">{t("Participantes", "Participants", "Participantes", "Участники", "Uczestnicy", "Katılımcılar")}</p><p className="mt-1 flex items-center gap-1.5 font-semibold text-slate-200"><Users className="h-3.5 w-3.5 text-violet-300" />{event.participants.length}</p></div>
                <div><p className="text-xs text-slate-500">{t("Valor bruto depositado", "Gross deposit", "Depósito bruto", "Сумма депозита до вычета комиссий", "Wpłata brutto", "Brüt yatırılan tutar")}</p><p className="mt-1 flex items-center gap-1.5 font-semibold text-slate-200"><Coins className="h-3.5 w-3.5 text-amber-300" />{formatSilver(grossTotal)}</p></div>
                  <div><p className="text-xs text-slate-500">{t("Taxas", "Fees", "Tasas", "Комиссии", "Opłaty", "Ücretler")}</p><p className="mt-1 font-semibold text-slate-200">{formatSilver(taxTotal)}</p></div>
                </div>
              </div>

              <button type="button" onClick={() => setExpanded(isExpanded ? null : event.id)} aria-expanded={isExpanded} className="mt-5 inline-flex cursor-pointer items-center gap-2 rounded-lg border border-white/10 px-3 py-2 text-xs font-bold text-slate-200 transition hover:bg-white/5">
                {isExpanded ? t("Ocultar detalhes", "Hide details", "Ocultar detalles", "Скрыть детали", "Ukryj szczegóły", "Detayları gizle") : t("Ver detalhes", "View details", "Ver detalles", "Подробнее", "Zobacz szczegóły", "Detayları gör")}
                {isExpanded ? <ChevronUp className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}
              </button>
            </div>

            {isExpanded && <div className="border-t border-white/8 bg-black/10 p-5 sm:p-6">
              <div className="mb-4 grid gap-3 sm:grid-cols-3">
                <ValueDetail label={t("Distribuído aos participantes", "Distributed to participants", "Distribuido a los participantes", "Распределено участникам", "Wypłacono uczestnikom", "Katılımcılara dağıtılan")} value={formatSilver(distributedValue)} />
                <ValueDetail label={t("Taxa da guild", "Guild fee", "Tasa del servidor", "Комиссия гильдии", "Opłata gildii", "Lonca ücreti")} value={formatSilver(guildFeeValue)} />
                <ValueDetail label={t("Taxa do vendedor", "Seller fee", "Tasa del vendedor", "Комиссия продавца", "Opłata sprzedawcy", "Satıcı ücreti")} value={formatSilver(sellerFeeValue)} />
              </div>
              <p className="mb-3 text-xs font-bold uppercase tracking-wider text-slate-500">{t("Participantes e tempo acumulado", "Participants and accumulated time", "Participantes y tiempo acumulado", "Участники и накопленное время", "Uczestnicy i łączny czas", "Katılımcılar ve toplam süre")}</p>
              {event.participants.length === 0
                ? <p className="rounded-xl border border-white/8 px-4 py-4 text-sm text-slate-400">{t("Nenhum participante registrado.", "No participants recorded.", "No hay participantes registrados.", "Участники не записаны.", "Nie zapisano uczestników.", "Kayıtlı katılımcı yok.")}</p>
                : <div className="overflow-x-auto rounded-xl border border-white/8"><table className="w-full min-w-[680px] text-left text-sm">
                    <thead className="bg-white/[0.035] text-xs uppercase tracking-wider text-slate-500"><tr><th className="px-4 py-3">{t("Membro", "Member", "Miembro", "Участник", "Uczestnik", "Üye")}</th><th className="px-4 py-3">{t("Status", "Status", "Estado", "Статус", "Status", "Durum")}</th><th className="px-4 py-3">{t("Participação", "Participation", "Participación", "Участие", "Udział", "Katılım")}</th><th className="px-4 py-3">{t("Tempo acumulado", "Accumulated time", "Tiempo acumulado", "Накопленное время", "Łączny czas", "Toplam süre")}</th><th className="px-4 py-3">{t("Valor recebido", "Amount received", "Importe recibido", "Получено", "Otrzymana kwota", "Alınan miktar")}</th></tr></thead>
                    <tbody className="divide-y divide-white/6">{event.participants.map((participant) => <tr key={participant.userId} className="text-slate-300"><td className="px-4 py-3 font-medium text-white">@{participant.userId}</td><td className="px-4 py-3">{participantStatus(participant.status)}</td><td className="px-4 py-3">{new Intl.NumberFormat(language, { maximumFractionDigits: 2 }).format(participant.percentage)}%</td><td className="px-4 py-3">{formatParticipantTime(participant.totalTime)}</td><td className="px-4 py-3">{formatSilver(hasFinancialSnapshot ? participant.valueEvent : null)}</td></tr>)}</tbody>
                  </table></div>}
            </div>}
          </article>;
        })}
      </div>}
    </div>
  );
}

function ValueDetail({ label, value }: { label: string; value: ReactNode }) {
  return <div className="rounded-xl border border-white/8 bg-white/[0.02] px-4 py-3"><p className="text-xs text-slate-500">{label}</p><p className="mt-1 text-sm font-semibold text-slate-200">{value}</p></div>;
}
