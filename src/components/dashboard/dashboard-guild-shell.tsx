"use client";

import { DashboardGuildProvider, DashboardLanguage } from "@/components/dashboard/dashboard-guild-context";
import { DashboardTopbar } from "@/components/dashboard/dashboard-topbar";
import { DashboardAuthExpiryHandler } from "@/components/dashboard/dashboard-auth-expiry-handler";
import { TrialActivationButton } from "@/components/dashboard/trial-activation-button";
import { DashboardGuild } from "@/lib/dashboard-guilds";
import { DashboardBillingState } from "@/lib/billing";
import { BarChart3, CalendarDays, LayoutDashboard, Sparkles, Users } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { dashboardText } from "./messages";

type DashboardGuildShellProps = {
  guild: DashboardGuild;
  guilds: DashboardGuild[];
  language: DashboardLanguage;
  user: { name?: string | null; image?: string | null } | null;
  billing: DashboardBillingState;
  isBotOwner?: boolean;
  children: React.ReactNode;
};

export function DashboardGuildShell({ guild, guilds, language, user, billing, children, isBotOwner = false }: DashboardGuildShellProps) {
  const pathname = usePathname();
  const overviewLabel = dashboardText(language, "Visão geral", "Overview", "Resumen", "Обзор", "Przegląd", "Genel bakış");
  const plansLabel = dashboardText(language, "Planos", "Plans", "Planes", "Планы", "Plany", "Planlar");
  const eventsLabel = dashboardText(language, "Eventos", "Events", "Eventos", "События", "Wydarzenia", "Etkinlikler");
  const playersLabel = dashboardText(language, "Jogadores", "Players", "Jugadores", "Игроки", "Gracze", "Oyuncular");
  const overviewHref = `/dashboard/${guild.id}`;
  const plansHref = `${overviewHref}/plans`;
  const eventsHref = `${overviewHref}/events`;
  const playersHref = `${overviewHref}/players`;
  const isPlans = pathname?.endsWith("/plans") ?? false;
  const isEvents = pathname?.endsWith("/events") ?? false;
  const isPlayers = pathname?.endsWith("/players") ?? false;
  const hasPremium = billing.plan !== "FREE" || billing.features.includes("EVENTS") || billing.features.includes("KILLBOARD");

  return (
    <DashboardGuildProvider value={{ guild, language, billing }}>
      <DashboardAuthExpiryHandler />
      <main className="min-h-screen bg-[#090a0f] text-white">
        <DashboardTopbar language={language} user={user} guilds={guilds} selectedGuildId={guild.id} isBotOwner={isBotOwner} />
        {isPlans && !hasPremium && <div className="border-b border-violet-300/15 bg-gradient-to-r from-violet-600/25 via-fuchsia-500/15 to-amber-400/15 px-4 py-3 lg:px-8">
          <div className="mx-auto flex max-w-[1500px] flex-nowrap items-center justify-between gap-3">
            <div className="flex min-w-0 flex-1 items-start gap-2 text-sm text-violet-50">
              <Sparkles className="mt-0.5 h-4 w-4 shrink-0 text-amber-300" />
              <span className="min-w-0 break-words">{billing.isTrial
                ? dashboardText(language, "Seu teste premium está ativo.", "Your premium trial is active.", "Tu prueba Premium está activa.", "Ваш пробный Premium активен.", "Twój okres próbny Premium jest aktywny.", "Premium denemeniz aktif.")
                : billing.paymentPending
                  ? dashboardText(language, "Há um pagamento em processamento. Aguarde a conclusão antes de ativar o teste.", "A payment is processing. Wait for it to complete before activating the trial.", "Hay un pago en proceso. Espera a que termine antes de activar la prueba.", "Платёж обрабатывается. Дождитесь завершения перед активацией пробного периода.", "Płatność jest przetwarzana. Poczekaj na jej zakończenie przed aktywacją okresu próbnego.", "Bir ödeme işleniyor. Denemeyi etkinleştirmeden önce tamamlanmasını bekleyin.")
                  : billing.trialUsed
                    ? dashboardText(language, "Esta guild já utilizou o teste gratuito.", "This guild has already used its free trial.", "Este servidor ya utilizó la prueba gratuita.", "Сервер уже использовал пробный период.", "Ten serwer wykorzystał już okres próbny.", "Bu sunucu ücretsiz denemeyi zaten kullandı.")
                  : dashboardText(language, "Experimente os recursos premium de Eventos e Killboard por 7 dias.", "Try premium Events and Killboard features free for 7 days.", "Prueba Eventos y Killboard Premium gratis durante 7 días.", "Попробуйте Premium-функции событий и Killboard бесплатно 7 дней.", "Wypróbuj funkcje Premium wydarzeń i Killboard przez 7 dni za darmo.", "Etkinlikler ve Killboard Premium özelliklerini 7 gün ücretsiz deneyin.")}</span>
            </div>
            {!hasPremium && !billing.trialUsed && !billing.paymentPending && (
              <TrialActivationButton guildId={guild.id} language={language} compact />
            )}
          </div>
        </div>}
        <div className="mx-auto flex max-w-[1500px]">
          <aside className="hidden w-60 shrink-0 border-r border-white/8 px-4 py-7 lg:block">
            <p className="mb-4 px-3 text-[11px] font-bold uppercase tracking-[0.18em] text-slate-500">{dashboardText(language, "Painel", "Dashboard", "Panel", "Панель", "Panel", "Panel")}</p>
            <nav className="space-y-1">
              <SidebarLink href={overviewHref} active={!isPlans && !isEvents && !isPlayers} icon={<LayoutDashboard className="h-4 w-4" />} label={overviewLabel} />
              <SidebarLink href={eventsHref} active={isEvents} icon={<CalendarDays className="h-4 w-4" />} label={eventsLabel} />
              <SidebarLink href={playersHref} active={isPlayers} icon={<Users className="h-4 w-4" />} label={playersLabel} />
              <SidebarLink href={plansHref} active={isPlans} icon={<BarChart3 className="h-4 w-4" />} label={plansLabel} />
            </nav>
          </aside>
          <section className="min-w-0 flex-1 px-4 py-8 sm:px-8 lg:px-12">
            <nav aria-label={dashboardText(language, "Navegação da guild", "Guild navigation", "Navegación del servidor", "Навигация по гильдии", "Nawigacja gildii", "Lonca gezintisi")} className="mb-6 flex items-center gap-2 overflow-x-auto whitespace-nowrap text-xs text-slate-500 lg:hidden">
              <Link href={overviewHref} className={!isPlans && !isEvents && !isPlayers ? "text-violet-200" : "hover:text-white"}>{overviewLabel}</Link>
              <span>•</span>
              <Link href={eventsHref} className={isEvents ? "text-violet-200" : "hover:text-white"}>{eventsLabel}</Link>
              <span>•</span>
              <Link href={playersHref} className={isPlayers ? "text-violet-200" : "hover:text-white"}>{playersLabel}</Link>
              <span>•</span>
              <Link href={plansHref} className={isPlans ? "text-violet-200" : "hover:text-white"}>{plansLabel}</Link>
            </nav>
            {children}
          </section>
        </div>
      </main>
    </DashboardGuildProvider>
  );
}

function SidebarLink({ href, active, icon, label }: { href: string; active: boolean; icon: React.ReactNode; label: string }) {
  return (
    <Link href={href} className={`flex items-center gap-3 rounded-xl px-3 py-2.5 text-sm font-semibold transition ${active ? "bg-violet-500/15 text-violet-100" : "text-slate-400 hover:bg-white/[0.04] hover:text-white"}`}>
      {icon}{label}
    </Link>
  );
}
