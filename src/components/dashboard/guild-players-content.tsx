"use client";

import { useDashboardGuild } from "@/components/dashboard/dashboard-guild-context";
import { notifyDashboardAuthFailure } from "@/components/dashboard/dashboard-auth-expiry";
import { dashboardText } from "@/components/dashboard/messages";
import { CalendarDays, ChevronLeft, ChevronRight, Clock3, RotateCcw, Users } from "lucide-react";
import Image from "next/image";
import { useEffect, useState } from "react";

type PlayersPeriod = "30d" | "3m" | "all";
type Player = {
  userId: string;
  discordDisplayName: string | null;
  eventsParticipated: string;
  totalTimeMs: string;
  averageTimeMs: string;
  currentBalance: string;
  totalEarned: string;
  lastEventAt: string | null;
};
type PlayersResponse = {
  players: Player[];
  page: number;
  pageSize: number;
  period: PlayersPeriod;
  totalRows: string;
  totalPages: number;
};

const pageSize = 25;

export function GuildPlayersContent() {
  const { guild, language } = useDashboardGuild();
  const t = (pt: string, en: string, es: string, ru: string, pl: string, tr: string) =>
    dashboardText(language, pt, en, es, ru, pl, tr);
  const [period, setPeriod] = useState<PlayersPeriod>("30d");
  const [page, setPage] = useState(1);
  const [data, setData] = useState<PlayersResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [retryKey, setRetryKey] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setFailed(false);
    const params = new URLSearchParams({ period, page: String(page), pageSize: String(pageSize) });

    fetch(`/api/dashboard/guilds/${encodeURIComponent(guild.id)}/players?${params}`, {
      cache: "no-store",
      signal: controller.signal,
    })
      .then(async (response) => {
        if (await notifyDashboardAuthFailure(response)) throw new Error("authentication_required");
        if (!response.ok) throw new Error("players_unavailable");
        return await response.json() as PlayersResponse;
      })
      .then((result) => {
        if (controller.signal.aborted) return;
        setData(result);
        if (result.page !== page) setPage(result.page);
      })
      .catch((error: unknown) => {
        if (!(error instanceof Error && error.name === "AbortError")) setFailed(true);
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });

    return () => controller.abort();
  }, [guild.id, page, period, retryKey]);

  const formatDuration = (value: string) => {
    let milliseconds: bigint;
    try { milliseconds = BigInt(value); } catch { milliseconds = BigInt(0); }
    const totalMinutes = milliseconds > BigInt(0) ? milliseconds / BigInt(60_000) : BigInt(0);
    const days = totalMinutes / BigInt(1_440);
    const hours = totalMinutes % BigInt(1_440) / BigInt(60);
    const minutes = totalMinutes % BigInt(60);
    return days > BigInt(0)
      ? t(`${days} d ${hours} h ${minutes} min`, `${days} d ${hours} h ${minutes} min`, `${days} d ${hours} h ${minutes} min`, `${days} д ${hours} ч ${minutes} мин`, `${days} d ${hours} godz. ${minutes} min`, `${days} g ${hours} sa ${minutes} dk`)
      : t(`${hours} h ${minutes} min`, `${hours} h ${minutes} min`, `${hours} h ${minutes} min`, `${hours} ч ${minutes} мин`, `${hours} godz. ${minutes} min`, `${hours} sa ${minutes} dk`);
  };

  const formatSilver = (value: string) => {
    const amount = Number(value);
    if (!Number.isFinite(amount)) return "—";
    const formattedAmount = new Intl.NumberFormat(language, { maximumFractionDigits: 2 }).format(amount);
    const silver = t("Pratas", "Silver", "Plata", "Серебро", "Srebro", "Gümüş");
    return <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
      {formattedAmount}
      <Image src="/images/silver-coins.png" alt={silver} title={silver} width={22} height={22} className="h-[22px] w-[22px] shrink-0 object-contain drop-shadow-[0_0_3px_rgba(226,232,240,0.55)]" />
    </span>;
  };

  const formatDate = (value: string | null) => {
    if (!value) return "—";
    const date = new Date(value);
    if (!Number.isFinite(date.getTime())) return "—";
    return new Intl.DateTimeFormat(language, { dateStyle: "medium", timeStyle: "short" }).format(date);
  };

  const periodLabel = (value: PlayersPeriod) => value === "30d"
    ? t("30 dias", "30 days", "30 días", "30 дней", "30 dni", "30 gün")
    : value === "3m"
      ? t("3 meses", "3 months", "3 meses", "3 месяца", "3 miesiące", "3 ay")
      : t("Todo o período", "All time", "Todo el período", "За всё время", "Cały okres", "Tüm zamanlar");

  const totalRowsNumber = Number(data?.totalRows ?? "0");
  const firstRank = totalRowsNumber === 0 ? 0 : (page - 1) * pageSize + 1;
  const lastRank = Math.min(page * pageSize, totalRowsNumber);

  return <div>
    <p className="text-xs font-bold uppercase tracking-[0.18em] text-violet-300">{t("Atividade", "Activity", "Actividad", "Активность", "Aktywność", "Etkinlik")}</p>
    <h1 className="mt-2 flex items-center gap-3 text-3xl font-bold tracking-tight text-white sm:text-4xl"><Users className="h-8 w-8 text-violet-300" />{t("Jogadores", "Players", "Jugadores", "Игроки", "Gracze", "Oyuncular")}</h1>
    <p className="mt-3 max-w-3xl text-slate-400">{t("Resumo de participação nos eventos registrados desta guild. A classificação prioriza o tempo total; saldo e total ganho são acumulados.", "Participation summary for recorded events in this guild. Rankings prioritize total time; balance and total earned are cumulative.", "Resumen de participación en eventos registrados de este servidor. La clasificación prioriza el tiempo total; el saldo y las ganancias son acumulados.", "Сводка участия в зарегистрированных событиях гильдии. Рейтинг учитывает общее время; баланс и заработок накопительные.", "Podsumowanie udziału w zarejestrowanych wydarzeniach gildii. Ranking sortuje według łącznego czasu; saldo i zarobki są skumulowane.", "Bu loncada kaydedilen etkinliklere katılım özeti. Sıralama toplam süreye göre yapılır; bakiye ve toplam kazanç birikimlidir.")}</p>

    <div className="mt-7 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
      <div role="group" aria-label={t("Filtrar período", "Filter period", "Filtrar período", "Фильтр периода", "Filtruj okres", "Dönemi filtrele")} className="flex flex-wrap gap-2">
        {(["30d", "3m", "all"] as const).map((value) => <button
          key={value}
          type="button"
          aria-pressed={period === value}
          onClick={() => { setPage(1); setPeriod(value); }}
          className={`rounded-full border px-4 py-2 text-sm font-semibold transition ${period === value ? "border-violet-300/40 bg-violet-300/10 text-violet-100" : "border-white/10 bg-white/[0.025] text-slate-400 hover:border-white/20 hover:text-white"}`}
        >{periodLabel(value)}</button>)}
      </div>
      {data && <p className="text-sm text-slate-500" aria-live="polite"><Users className="mr-1.5 inline h-4 w-4" />{new Intl.NumberFormat(language).format(totalRowsNumber)} {t("jogadores", "players", "jugadores", "игроков", "graczy", "oyuncu")}</p>}
    </div>

    {loading && <div className="mt-6 overflow-hidden rounded-2xl border border-white/10" aria-busy="true" aria-label={t("Carregando jogadores", "Loading players", "Cargando jugadores", "Загрузка игроков", "Ładowanie graczy", "Oyuncular yükleniyor")}>
      <div className="space-y-3 p-5">{[0, 1, 2, 3, 4].map((item) => <div key={item} className="h-11 animate-pulse rounded-lg bg-white/[0.04]" />)}</div>
      <span className="sr-only" role="status">{t("Carregando jogadores", "Loading players", "Cargando jugadores", "Загрузка игроков", "Ładowanie graczy", "Oyuncular yükleniyor")}</span>
    </div>}

    {!loading && failed && <div role="alert" className="mt-6 flex flex-col items-start gap-3 rounded-2xl border border-rose-400/20 bg-rose-400/[0.06] p-5 text-sm text-rose-100 sm:flex-row sm:items-center sm:justify-between">
      <span>{t("Não foi possível carregar os jogadores. Tente novamente.", "Players could not be loaded. Try again.", "No se pudieron cargar los jugadores. Inténtalo de nuevo.", "Не удалось загрузить игроков. Попробуйте снова.", "Nie udało się wczytać graczy. Spróbuj ponownie.", "Oyuncular yüklenemedi. Tekrar deneyin.")}</span>
      <button type="button" onClick={() => setRetryKey((value) => value + 1)} className="inline-flex items-center gap-2 rounded-lg border border-rose-200/20 px-3 py-2 font-semibold hover:bg-rose-200/10"><RotateCcw className="h-4 w-4" />{t("Tentar novamente", "Retry", "Reintentar", "Повторить", "Spróbuj ponownie", "Tekrar dene")}</button>
    </div>}

    {!loading && !failed && data?.players.length === 0 && <div className="mt-6 rounded-2xl border border-white/10 bg-white/[0.025] p-8 text-center">
      <CalendarDays className="mx-auto h-8 w-8 text-violet-300" />
      <p className="mt-3 font-semibold text-white">{t("Nenhum jogador neste período", "No players in this period", "No hay jugadores en este período", "За этот период игроков нет", "Brak graczy w tym okresie", "Bu dönemde oyuncu yok")}</p>
      <p className="mt-1 text-sm text-slate-400">{t("Jogadores aparecem após participarem de eventos finalizados ou registrados.", "Players appear after participating in finished or recorded events.", "Los jugadores aparecen después de participar en eventos finalizados o registrados.", "Игроки появляются после участия в завершённых или записанных событиях.", "Gracze pojawią się po udziale w zakończonych lub zarejestrowanych wydarzeniach.", "Oyuncular, tamamlanmış veya kaydedilmiş etkinliklere katıldıktan sonra görünür.")}</p>
    </div>}

    {!loading && !failed && Boolean(data?.players.length) && data && <>
      <div className="mt-6 overflow-x-auto rounded-2xl border border-white/10 bg-white/[0.02]">
        <table className="w-full min-w-[1120px] text-left text-sm">
          <caption className="sr-only">{t("Jogadores ordenados por tempo total de participação", "Players ranked by total participation time", "Jugadores ordenados por tiempo total de participación", "Игроки отсортированы по общему времени участия", "Gracze według łącznego czasu udziału", "Toplam katılım süresine göre sıralanan oyuncular")}</caption>
          <thead className="bg-white/[0.04] text-[11px] uppercase tracking-wider text-slate-500">
            <tr>
              <th scope="col" className="px-4 py-4">#</th>
              <th scope="col" className="px-4 py-4">{t("Jogador", "Player", "Jugador", "Игрок", "Gracz", "Oyuncu")}</th>
              <th scope="col" className="px-4 py-4">{t("Eventos participados", "Events participated", "Eventos participados", "Событий посещено", "Udział w wydarzeniach", "Katıldığı etkinlikler")}</th>
              <th scope="col" className="px-4 py-4"><span className="inline-flex items-center gap-1.5"><Clock3 className="h-3.5 w-3.5" />{t("Tempo total", "Total time", "Tiempo total", "Общее время", "Łączny czas", "Toplam süre")}</span></th>
              <th scope="col" className="px-4 py-4">{t("Tempo médio / evento", "Average time / event", "Tiempo medio / evento", "Среднее время / событие", "Średni czas / wydarzenie", "Etkinlik başına ortalama süre")}</th>
              <th scope="col" className="px-4 py-4">{t("Saldo atual", "Current balance", "Saldo actual", "Текущий баланс", "Aktualne saldo", "Mevcut bakiye")}</th>
              <th scope="col" className="px-4 py-4">{t("Total ganho", "Total earned", "Total ganado", "Всего заработано", "Łączne zarobki", "Toplam kazanç")}</th>
              <th scope="col" className="px-4 py-4">{t("Último evento", "Last event", "Último evento", "Последнее событие", "Ostatnie wydarzenie", "Son etkinlik")}</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-white/6">
            {data.players.map((player, index) => <tr key={player.userId} className="text-slate-300 transition hover:bg-white/[0.025]">
              <td className="px-4 py-4 font-mono text-xs text-violet-300">{(page - 1) * data.pageSize + index + 1}</td>
              <th scope="row" className="max-w-48 break-words px-4 py-4 text-left font-semibold text-white">
                {player.discordDisplayName ? <bdi>{player.discordDisplayName}</bdi> : <span className="font-mono text-xs">{player.userId}</span>}
              </th>
              <td className="px-4 py-4 tabular-nums">{new Intl.NumberFormat(language).format(Number(player.eventsParticipated))}</td>
              <td className="px-4 py-4 whitespace-nowrap tabular-nums">{formatDuration(player.totalTimeMs)}</td>
              <td className="px-4 py-4 whitespace-nowrap tabular-nums">{formatDuration(player.averageTimeMs)}</td>
              <td className="px-4 py-4 whitespace-nowrap tabular-nums">{formatSilver(player.currentBalance)}</td>
              <td className="px-4 py-4 whitespace-nowrap tabular-nums">{formatSilver(player.totalEarned)}</td>
              <td className="px-4 py-4 whitespace-nowrap text-slate-400">{formatDate(player.lastEventAt)}</td>
            </tr>)}
          </tbody>
        </table>
      </div>

      <nav aria-label={t("Paginação de jogadores", "Player pagination", "Paginación de jugadores", "Пагинация игроков", "Paginacja graczy", "Oyuncu sayfalandırma")} className="mt-4 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <p className="text-xs text-slate-500">{t(`Exibindo ${firstRank}–${lastRank} de ${new Intl.NumberFormat(language).format(totalRowsNumber)}`, `Showing ${firstRank}–${lastRank} of ${new Intl.NumberFormat(language).format(totalRowsNumber)}`, `Mostrando ${firstRank}–${lastRank} de ${new Intl.NumberFormat(language).format(totalRowsNumber)}`, `Показано ${firstRank}–${lastRank} из ${new Intl.NumberFormat(language).format(totalRowsNumber)}`, `Wyświetlanie ${firstRank}–${lastRank} z ${new Intl.NumberFormat(language).format(totalRowsNumber)}`, `${new Intl.NumberFormat(language).format(totalRowsNumber)} oyuncudan ${firstRank}–${lastRank} gösteriliyor`)}</p>
        <div className="flex items-center gap-2">
          <button type="button" onClick={() => setPage((current) => Math.max(1, current - 1))} disabled={page <= 1 || loading} className="inline-flex items-center gap-1 rounded-lg border border-white/10 px-3 py-2 text-sm font-semibold text-slate-200 hover:bg-white/5 disabled:cursor-not-allowed disabled:opacity-40"><ChevronLeft className="h-4 w-4" />{t("Anterior", "Previous", "Anterior", "Назад", "Poprzednia", "Önceki")}</button>
          <span className="min-w-[5rem] text-center text-xs tabular-nums text-slate-400">{t(`Página ${page} de ${data.totalPages}`, `Page ${page} of ${data.totalPages}`, `Página ${page} de ${data.totalPages}`, `Страница ${page} из ${data.totalPages}`, `Strona ${page} z ${data.totalPages}`, `${page} / ${data.totalPages}. sayfa`)}</span>
          <button type="button" onClick={() => setPage((current) => Math.min(data.totalPages, current + 1))} disabled={page >= data.totalPages || loading} className="inline-flex items-center gap-1 rounded-lg border border-white/10 px-3 py-2 text-sm font-semibold text-slate-200 hover:bg-white/5 disabled:cursor-not-allowed disabled:opacity-40">{t("Próxima", "Next", "Siguiente", "Вперёд", "Następna", "Sonraki")}<ChevronRight className="h-4 w-4" /></button>
        </div>
      </nav>
    </>}
  </div>;
}
