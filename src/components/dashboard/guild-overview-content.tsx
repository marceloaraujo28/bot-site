"use client";

import { useDashboardGuild } from "@/components/dashboard/dashboard-guild-context";
import {
  CheckCircle2,
  ExternalLink,
} from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { TrialActivationButton } from "@/components/dashboard/trial-activation-button";
import { Locale } from "@/config/i18n.config";
import { dashboardText } from "./messages";
import { KillboardRegionStatus } from "./killboard-region-status";

const FREE_EVENT_LIMIT = 3;
const FREE_KILLBOARD_LIMIT = 30;

function formatDate(value: string, language: Locale) {
  return new Intl.DateTimeFormat(language, {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone: "UTC",
  }).format(new Date(value));
}

export function GuildOverviewContent() {
  const { guild, language, billing } = useDashboardGuild();
  const t = (pt: string, en: string, es: string, ru: string, pl: string, tr: string) => dashboardText(language, pt, en, es, ru, pl, tr);
  const plansHref = `/dashboard/${guild.id}/plans`;
  const [feedback, setFeedback] = useState<
    "activated" | "already_used" | "paid_subscription" | "pending_payment" | "error" | null
  >(null);

  const planName = billing.isTrial
    ? t("Teste Premium", "Premium Trial", "Prueba Premium", "Пробный Premium", "Premium próbny", "Premium Deneme")
    : billing.plan === "FREE"
      ? t("Gratuito", "Free", "Gratis", "Бесплатно", "Darmowy", "Ücretsiz")
      : "Premium";
  const isPremium = billing.plan !== "FREE" || billing.features.includes("EVENTS") || billing.features.includes("KILLBOARD");

  return (
    <>
      <p className="text-xs font-bold uppercase tracking-[0.18em] text-violet-300">
        {t("Visão geral", "Overview", "Resumen", "Обзор", "Przegląd", "Genel bakış")}
      </p>
      <h1 className="mt-2 text-3xl font-bold tracking-tight text-white sm:text-4xl">
        {t(`Tudo sob controle em ${guild.name}`, `Everything under control in ${guild.name}`, `Todo bajo control en ${guild.name}`, `Всё под контролем на сервере ${guild.name}`, `Wszystko pod kontrolą na serwerze ${guild.name}`, `${guild.name} sunucusunda her şey kontrol altında`)}
      </h1>
      <p className="mt-3 max-w-2xl text-slate-400">
        {t("Acompanhe seu plano, consumo diário e recursos premium da sua guild.", "Track your guild's plan, daily usage and premium features.", "Consulta el plan, el uso diario y las funciones Premium de tu servidor.", "Отслеживайте план, ежедневное использование и Premium-функции сервера.", "Sprawdzaj plan, dzienne zużycie i funkcje Premium serwera.", "Sunucunuzun planını, günlük kullanımını ve Premium özelliklerini takip edin.")}
      </p>

      <div className="mt-8 grid gap-4 md:grid-cols-3">
        <MetricCard
          label={t("Plano atual", "Current plan", "Plan actual", "Текущий план", "Aktualny plan", "Mevcut plan")}
          value={planName}
          accent="violet"
        />
        <MetricCard
          label={t("Status do bot", "Bot status", "Estado del bot", "Статус бота", "Status bota", "Bot durumu")}
          value={t("Ativo", "Active", "Activo", "Активен", "Aktywny", "Aktif")}
          accent="emerald"
        />
        <MetricCard
          label={t("Validade", "Valid until", "Válido hasta", "Действует до", "Ważny do", "Geçerlilik")}
          value={
            billing.validUntil
              ? formatDate(billing.validUntil, language)
              : t("Sem expiração", "No expiry", "Sin vencimiento", "Без срока", "Bez terminu", "Süresiz")
          }
          accent="amber"
        />
      </div>

      <KillboardRegionStatus guildId={guild.id} language={language} />

      <section className="mt-8 rounded-3xl border border-white/10 bg-white/[0.025] p-6 sm:p-7">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <p className="text-xs font-bold uppercase tracking-[0.18em] text-slate-500">
              {isPremium
                ? t("Recursos Premium", "Premium features", "Funciones Premium", "Функции Premium", "Funkcje Premium", "Premium özellikleri")
                : t("Uso de hoje", "Today's usage", "Uso de hoy", "Использование сегодня", "Dzisiejsze zużycie", "Bugünkü kullanım")}
            </p>
            <h2 className="mt-2 text-xl font-bold text-white">
              {isPremium
                ? t("Sua guild está sem limites", "Your guild is unlimited", "Tu servidor no tiene límites", "На вашем сервере нет ограничений", "Twój serwer nie ma limitów", "Sunucunuz sınırsız")
                : t("Cotas gratuitas em UTC", "Free quotas in UTC", "Cuotas gratuitas en UTC", "Бесплатные лимиты по UTC", "Darmowe limity w UTC", "UTC ücretsiz kotaları")}
            </h2>
          </div>
          <p className="text-xs text-slate-500">
            {isPremium
              ? t("Enquanto o plano estiver ativo.", "While your plan is active.", "Mientras tu plan esté activo.", "Пока ваш план активен.", "Gdy plan jest aktywny.", "Planınız aktif olduğu sürece.")
              : t("Market permanece gratuito e ilimitado.", "Market remains free and unlimited.", "Market sigue siendo gratis e ilimitado.", "Market остаётся бесплатным и без ограничений.", "Market pozostaje darmowy i bez limitu.", "Market ücretsiz ve sınırsız kalır.")}
          </p>
        </div>
        {isPremium ? (
          <div className="mt-5 grid gap-4 md:grid-cols-3">
            <FeatureCard label={t("Eventos", "Events", "Eventos", "События", "Wydarzenia", "Etkinlikler")} value={t("Ilimitados", "Unlimited", "Ilimitados", "Без ограничений", "Bez limitu", "Sınırsız")} />
            <FeatureCard label="Killboard" value={t("Ilimitado", "Unlimited", "Ilimitado", "Без ограничений", "Bez limitu", "Sınırsız")} />
            <FeatureCard label="Market" value={t("Gratuito e ilimitado", "Free and unlimited", "Gratis e ilimitado", "Бесплатно и без ограничений", "Za darmo i bez limitu", "Ücretsiz ve sınırsız")} />
          </div>
        ) : (
          <div className="mt-5 grid gap-4 md:grid-cols-2">
            <UsageCard
              label={t("Eventos iniciados", "Events started", "Eventos iniciados", "Начатые события", "Rozpoczęte wydarzenia", "Başlatılan etkinlikler")}
              count={billing.usage.EVENTS_STARTED}
              limit={FREE_EVENT_LIMIT}
              language={language}
            />
            <UsageCard
              label={t("Notificações de Killboard", "Killboard notifications", "Notificaciones de Killboard", "Уведомления Killboard", "Powiadomienia Killboard", "Killboard bildirimleri")}
              count={billing.usage.KILLBOARD_NOTIFICATION}
              limit={FREE_KILLBOARD_LIMIT}
              language={language}
            />
          </div>
        )}
      </section>

      {!isPremium && <section className="relative mt-8 overflow-hidden rounded-3xl border border-violet-300/20 bg-[#131526] p-7 shadow-2xl sm:p-9">
        <div className="absolute inset-0 bg-[radial-gradient(circle_at_85%_15%,rgba(137,92,246,0.25),transparent_30%),radial-gradient(circle_at_20%_90%,rgba(245,158,11,0.18),transparent_35%)]" />
        <div className="relative max-w-2xl">
          <p className="text-xs font-bold uppercase tracking-[0.18em] text-amber-300">
            {t("Teste premium", "Premium trial", "Prueba Premium", "Пробный Premium", "Okres próbny Premium", "Premium deneme")}
          </p>
          <h2 className="mt-3 text-2xl font-bold text-white">
            {billing.isTrial
              ? t("Seu teste de Eventos e Killboard está ativo", "Your Events and Killboard trial is active", "Tu prueba de Eventos y Killboard está activa", "Пробный период событий и Killboard активен", "Okres próbny wydarzeń i Killboard jest aktywny", "Etkinlikler ve Killboard denemeniz aktif")
              : t("Desbloqueie Eventos e Killboard por 7 dias", "Unlock Events and Killboard for 7 days", "Desbloquea Eventos y Killboard por 7 días", "Откройте события и Killboard на 7 дней", "Odblokuj wydarzenia i Killboard na 7 dni", "Etkinlikler ve Killboard'un kilidini 7 gün açın")}
          </h2>
          <p className="mt-3 text-sm leading-6 text-slate-300">
            {billing.isTrial
              ? t("O teste não tem cobrança automática e expira na data informada acima.", "The trial has no automatic charge and expires on the date above.", "La prueba no tiene cobro automático y vence en la fecha indicada.", "Пробный период истекает в указанную дату без автоматического списания.", "Okres próbny wygasa w podanym terminie bez automatycznej płatności.", "Deneme yukarıda belirtilen tarihte otomatik ücret alınmadan sona erer.")
              : billing.trialUsed
                ? t("Esta guild já utilizou o período gratuito. Em breve você poderá escolher um plano pago.", "This guild has already used its free period. You will be able to choose a paid plan soon.", "Este servidor ya utilizó el período gratuito. Pronto podrás elegir un plan de pago.", "Этот сервер уже использовал пробный период. Скоро можно будет выбрать платный план.", "Ten serwer wykorzystał już darmowy okres. Wkrótce będzie można wybrać płatny plan.", "Bu sunucu ücretsiz denemeyi kullandı. Yakında ücretli bir plan seçebileceksiniz.")
                : billing.paymentPending
                  ? t("Há um pagamento em processamento. Aguarde a conclusão antes de ativar o teste.", "A payment is processing. Wait for it to complete before activating the trial.", "Hay un pago en proceso. Espera a que termine antes de activar la prueba.", "Платёж обрабатывается. Дождитесь завершения перед активацией пробного периода.", "Płatność jest przetwarzana. Poczekaj na jej zakończenie przed aktywacją okresu próbnego.", "Bir ödeme işleniyor. Denemeyi etkinleştirmeden önce tamamlanmasını bekleyin.")
                  : t("Ative uma única vez quando quiser. Não solicitaremos cartão nem criaremos cobrança automática.", "Activate it once whenever you are ready. No card and no automatic charge are required.", "Actívala una vez cuando quieras. No solicitamos tarjeta ni cobros automáticos.", "Активируйте один раз, когда будете готовы. Карта и автоматические платежи не требуются.", "Aktywuj raz, kiedy chcesz. Karta ani automatyczne płatności nie są wymagane.", "Hazır olduğunuzda bir kez etkinleştirin. Kart veya otomatik ödeme gerekmez.")}
          </p>

          {feedback === "activated" && (
            <Feedback tone="success">
              {t("Teste ativado com sucesso. Atualizando seu painel…", "Trial activated successfully. Updating your dashboard…", "Prueba activada. Actualizando tu panel…", "Пробный период активирован. Обновляем панель…", "Okres próbny aktywowany. Aktualizowanie panelu…", "Deneme etkinleştirildi. Panel güncelleniyor…")}
            </Feedback>
          )}
          {feedback === "already_used" && (
            <Feedback tone="neutral">
              {t("Esta guild já utilizou o teste gratuito.", "This guild has already used the free trial.", "Este servidor ya utilizó la prueba gratuita.", "Этот сервер уже использовал пробный период.", "Ten serwer wykorzystał już darmowy okres próbny.", "Bu sunucu ücretsiz denemeyi zaten kullandı.")}
            </Feedback>
          )}
          {feedback === "paid_subscription" && (
            <Feedback tone="neutral">
              {t("Esta guild já possui uma assinatura ativa.", "This guild already has an active subscription.", "Este servidor ya tiene una suscripción activa.", "На этом сервере уже есть активная подписка.", "Ten serwer ma już aktywną subskrypcję.", "Bu sunucunun zaten aktif bir aboneliği var.")}
            </Feedback>
          )}
          {feedback === "pending_payment" && !billing.paymentPending && (
            <Feedback tone="neutral">
              {t("Existe um pagamento pendente para este servidor. Aguarde sua conclusão antes de ativar o teste.", "A payment is pending for this server. Please wait for it to complete before activating the trial.", "Hay un pago pendiente para este servidor. Espera a que termine antes de activar la prueba.", "Для сервера ожидается платёж. Дождитесь его завершения перед активацией пробного периода.", "Dla tego serwera oczekuje płatność. Poczekaj na jej zakończenie przed aktywacją okresu próbnego.", "Bu sunucu için bekleyen bir ödeme var. Denemeyi etkinleştirmeden önce tamamlanmasını bekleyin.")}
            </Feedback>
          )}
          {feedback === "error" && (
            <Feedback tone="error">
              {t("Não foi possível ativar o teste agora. Confirme sua permissão de Administrador e tente novamente.", "We could not activate the trial now. Confirm your Administrator permission and try again.", "No se pudo activar la prueba. Confirma tu permiso de administrador y vuelve a intentarlo.", "Не удалось активировать пробный период. Проверьте права администратора и повторите попытку.", "Nie udało się aktywować okresu próbnego. Sprawdź uprawnienia administratora i spróbuj ponownie.", "Deneme etkinleştirilemedi. Yönetici izninizi kontrol edip tekrar deneyin.")}
            </Feedback>
          )}

          <div className="mt-6 flex flex-wrap gap-3">
            {!isPremium && !billing.trialUsed && !billing.paymentPending && (
              <TrialActivationButton guildId={guild.id} language={language} onResult={setFeedback} />
            )}
            <Link
              href={plansHref}
              className="inline-flex items-center gap-2 rounded-xl border border-violet-300/35 bg-violet-500/10 px-4 py-2.5 text-sm font-bold text-violet-100 transition hover:bg-violet-500/20"
            >
              {t("Ver planos", "View plans", "Ver planes", "Посмотреть планы", "Zobacz plany", "Planları gör")}
              <ExternalLink className="h-4 w-4" />
            </Link>
          </div>
        </div>
      </section>}
    </>
  );
}

function MetricCard({
  label,
  value,
  accent,
}: {
  label: string;
  value: string;
  accent: "violet" | "emerald" | "amber";
}) {
  const colors = {
    violet: "border-violet-400/25",
    emerald: "border-emerald-400/25",
    amber: "border-amber-400/25",
  }[accent];
  return (
    <article className={`rounded-2xl border bg-white/[0.025] p-5 ${colors}`}>
      <p className="text-xs font-semibold uppercase tracking-wider text-slate-500">
        {label}
      </p>
      <p className="mt-3 text-xl font-bold text-white">{value}</p>
    </article>
  );
}

function UsageCard({
  label,
  count,
  limit,
  language,
}: {
  label: string;
  count: number;
  limit: number;
  language: Locale;
}) {
  return (
    <article className="rounded-2xl border border-white/10 bg-black/10 p-5">
      <p className="text-sm font-semibold text-slate-300">{label}</p>
      <p className="mt-2 text-2xl font-bold text-white">
        {count} / {limit}
      </p>
      <p className="mt-1 text-xs text-slate-500">
        {dashboardText(language, "Reinicia à meia-noite UTC", "Resets at midnight UTC", "Se reinicia a medianoche UTC", "Сброс в полночь UTC", "Reset o północy UTC", "UTC gece yarısı sıfırlanır")}
      </p>
    </article>
  );
}

function FeatureCard({ label, value }: { label: string; value: string }) {
  return (
    <article className="rounded-2xl border border-emerald-400/20 bg-emerald-400/[0.04] p-5">
      <p className="text-sm font-semibold text-slate-300">{label}</p>
      <p className="mt-2 text-2xl font-bold text-emerald-200">{value}</p>
    </article>
  );
}

function Feedback({
  tone,
  children,
}: {
  tone: "success" | "neutral" | "error";
  children: React.ReactNode;
}) {
  const className = {
    success: "border-emerald-400/30 bg-emerald-400/10 text-emerald-100",
    neutral: "border-white/15 bg-white/5 text-slate-200",
    error: "border-rose-400/30 bg-rose-400/10 text-rose-100",
  }[tone];
  return (
    <p className={`mt-5 rounded-xl border px-4 py-3 text-sm ${className}`}>
      {tone === "success" && <CheckCircle2 className="mr-2 inline h-4 w-4" />}
      {children}
    </p>
  );
}
