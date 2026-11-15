"use client";

import { useEffect, useState } from "react";
import { Locale } from "@/config/i18n.config";
import { dashboardText } from "./messages";

type Region = "americas" | "europe" | "asia";
type RegionStatus = {
  region: Region;
  lastSuccessAt: string | null;
  latestEventOccurredAt: string | null;
  unavailableSince: string | null;
};

const REGIONS: Region[] = ["americas", "europe", "asia"];
const STALE_AFTER_MS = 2 * 60 * 1000;
const FEED_STALE_AFTER_MS = 60 * 60 * 1000;

function relativeTime(milliseconds: number, language: Locale) {
  const elapsedSeconds = Math.max(0, Math.floor(milliseconds / 1000));
  const [value, unit] = elapsedSeconds < 60
    ? [elapsedSeconds, "second"]
    : elapsedSeconds < 3600
      ? [Math.floor(elapsedSeconds / 60), "minute"]
      : elapsedSeconds < 86_400
        ? [Math.floor(elapsedSeconds / 3600), "hour"]
        : [Math.floor(elapsedSeconds / 86_400), "day"];
  return new Intl.RelativeTimeFormat(language, { numeric: "always" }).format(-value, unit as Intl.RelativeTimeFormatUnit);
}

function elapsedDuration(milliseconds: number, language: Locale) {
  const totalMinutes = Math.max(0, Math.floor(milliseconds / 60_000));
  const days = Math.floor(totalMinutes / 1_440);
  const hours = Math.floor((totalMinutes % 1_440) / 60);
  const minutes = totalMinutes % 60;
  const units = language.startsWith("pt")
    ? ["d", "h", "min"]
    : language.startsWith("es")
      ? ["d", "h", "min"]
      : language.startsWith("ru")
        ? ["д", "ч", "мин"]
        : language.startsWith("pl")
          ? ["d", "godz.", "min"]
          : language.startsWith("tr")
            ? ["g", "sa", "dk"]
            : ["d", "h", "m"];
  const parts = [days, hours, minutes];
  const firstVisible = days > 0 ? 0 : hours > 0 ? 1 : 2;
  return parts
    .slice(firstVisible)
    .map((value, index) => `${value}${units[firstVisible + index]}`)
    .join(" ");
}

function formatSyncDelay(milliseconds: number, language: Locale) {
  const minutes = Math.max(0, Math.floor(milliseconds / 60_000));
  if (minutes === 0) {
    return dashboardText(language, "<1 min", "<1 min", "<1 min", "<1 мин", "<1 min", "<1 dk");
  }
  return `${String(minutes).padStart(2, "0")} ${dashboardText(language, "min", "min", "min", "мин", "min", "dk")}`;
}

export function KillboardRegionStatus({ guildId, language }: { guildId: string; language: Locale }) {
  const [regions, setRegions] = useState<RegionStatus[] | null>(null);
  const [now, setNow] = useState(Date.now());

  useEffect(() => {
    let disposed = false;
    const controller = new AbortController();
    const refresh = async () => {
      try {
        const response = await fetch(`/api/dashboard/guilds/${encodeURIComponent(guildId)}/killboard-status`, {
          cache: "no-store",
          signal: controller.signal,
        });
        if (!response.ok) return;
        const body = (await response.json()) as { regions?: RegionStatus[] };
        if (!disposed && Array.isArray(body.regions)) setRegions(body.regions);
      } catch {
        // Keep the latest known status visible if a refresh fails.
      }
    };

    void refresh();
    const poll = window.setInterval(() => void refresh(), 60_000);
    const clock = window.setInterval(() => setNow(Date.now()), 10_000);
    return () => {
      disposed = true;
      controller.abort();
      window.clearInterval(poll);
      window.clearInterval(clock);
    };
  }, [guildId]);

  const labels: Record<Region, string> = {
    americas: dashboardText(language, "Américas", "Americas", "Américas", "Америка", "Ameryki", "Amerika"),
    europe: dashboardText(language, "Europa", "Europe", "Europa", "Европа", "Europa", "Avrupa"),
    asia: dashboardText(language, "Ásia", "Asia", "Asia", "Азия", "Azja", "Asya"),
  };

  return (
    <section className="mt-6" aria-label="Killboard">
      <h2 className="mb-3 text-xs font-bold uppercase tracking-[0.18em] text-slate-500">Killboard</h2>
      <div className="grid gap-3 sm:grid-cols-3">
        {REGIONS.map((region) => {
          const state = regions?.find((item) => item.region === region);
          const lastSuccess = state?.lastSuccessAt ? new Date(state.lastSuccessAt).getTime() : null;
          const latestEventOccurredAt = state?.latestEventOccurredAt ? new Date(state.latestEventOccurredAt).getTime() : null;
          const persistedOutage = state?.unavailableSince ? new Date(state.unavailableSince).getTime() : null;
          const syncDelay = lastSuccess !== null && latestEventOccurredAt !== null
            ? Math.max(0, lastSuccess - latestEventOccurredAt)
            : null;
          const staleWithoutFailure = lastSuccess !== null && now - lastSuccess >= STALE_AFTER_MS && persistedOutage === null;
          const online = Boolean(state && persistedOutage === null && lastSuccess !== null && !staleWithoutFailure);
          const feedHasNoRecentEvents = latestEventOccurredAt !== null && now - latestEventOccurredAt > FEED_STALE_AFTER_MS;
          const statusText = !state
            ? dashboardText(language, "Aguardando atualização", "Waiting for update", "Esperando actualización", "Ожидание обновления", "Oczekiwanie na aktualizację", "Güncelleme bekleniyor")
            : persistedOutage !== null
              ? dashboardText(language, "Indisponível", "Unavailable", "No disponible", "Недоступен", "Niedostępny", "Kullanılamıyor") + " " + relativeTime(now - persistedOutage, language)
            : lastSuccess === null
              ? dashboardText(language, "Aguardando atualização", "Waiting for update", "Esperando actualización", "Ожидание обновления", "Oczekiwanie na aktualizację", "Güncelleme bekleniyor")
            : staleWithoutFailure
              ? dashboardText(language, "Status sem confirmação recente", "Status not recently confirmed", "Estado sin confirmación reciente", "Статус давно не подтверждался", "Status niepotwierdzony od niedawna", "Durum yakın zamanda doğrulanmadı")
            : online
              ? latestEventOccurredAt !== null
                ? feedHasNoRecentEvents
                  ? dashboardText(language, `Sem eventos há ${elapsedDuration(now - latestEventOccurredAt, language)}`, `No events for ${elapsedDuration(now - latestEventOccurredAt, language)}`, `Sin eventos desde hace ${elapsedDuration(now - latestEventOccurredAt, language)}`, `Нет событий ${elapsedDuration(now - latestEventOccurredAt, language)}`, `Brak zdarzeń od ${elapsedDuration(now - latestEventOccurredAt, language)}`, `${elapsedDuration(now - latestEventOccurredAt, language)} süredir etkinlik yok`)
                  : dashboardText(language, "Delay", "Delay", "Retraso", "Задержка", "Opóźnienie", "Gecikme") + ": " + formatSyncDelay(syncDelay ?? 0, language)
                : dashboardText(language, "Atraso indisponível", "Delay unavailable", "Retraso no disponible", "Задержка недоступна", "Opóźnienie niedostępne", "Gecikme bilgisi yok")
              : dashboardText(language, "Aguardando atualização", "Waiting for update", "Esperando actualización", "Ожидание обновления", "Oczekiwanie na aktualizację", "Güncelleme bekleniyor");

          return (
            <article key={region} className="flex min-w-0 items-center justify-between gap-3 rounded-xl border border-white/10 bg-white/[0.025] px-4 py-3">
              <span className="truncate text-sm font-semibold text-slate-200">{labels[region]}</span>
              <span className="flex shrink-0 items-center gap-2 text-xs text-slate-400" aria-live="polite">
                <span className={`h-2 w-2 rounded-full ${persistedOutage !== null || (online && feedHasNoRecentEvents) ? "bg-rose-400" : online ? "bg-emerald-400" : "bg-slate-500"}`} />
                {statusText}
              </span>
            </article>
          );
        })}
      </div>
    </section>
  );
}
