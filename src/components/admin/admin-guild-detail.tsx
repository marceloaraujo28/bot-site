"use client";

import { ArrowLeft, CalendarClock, CheckCircle2, CreditCard, Database, History, LoaderCircle, ShieldAlert, ShieldCheck, XCircle } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { FormEvent, useState } from "react";
import { Locale } from "@/config/i18n.config";
import { dashboardText } from "@/components/dashboard/messages";
import { FREE_EVENT_LIMIT, FREE_KILLBOARD_LIMIT } from "@/lib/free-usage-limits";

type Language = Locale;
type Action = "grant" | "change" | "extend" | "revoke" | "revoke_trial" | "end_premium";

type Detail = {
  guild: Record<string, unknown>;
  billing: { plan: string; isTrial: boolean; validUntil: string | null; features: string[]; usage: Record<string, number> };
  subscriptions: Array<Record<string, unknown>>;
  webhookEvents: Array<Record<string, unknown>>;
  audit: Array<Record<string, unknown>>;
};

const text = {
  "pt-BR": {
    back: "Servidores", title: "Gestão da guild", configured: "Configurada", installed: "Instalada", plan: "Plano atual", trial: "Trial", validUntil: "Validade", noExpiry: "Sem vencimento", features: "Recursos ativos", usage: "Uso de hoje (UTC)",
    manual: "Ajuste manual de plano", manualDescription: "Esta ação é auditada e não representa uma cobrança de pagamento.", action: "Ação", grant: "Conceder plano", change: "Trocar plano", extend: "Estender plano", revoke: "Revogar plano manual", product: "Produto", duration: "Duração em dias", reason: "Motivo obrigatório", confirm: "Confirmo que quero aplicar esta alteração manual.", submit: "Aplicar alteração", applying: "Aplicando…", success: "Alteração aplicada e registrada na auditoria.", error: "Não foi possível aplicar a alteração.",
    subscriptions: "Assinaturas", webhooks: "Eventos de pagamento", audit: "Auditoria", empty: "Nenhum registro encontrado.", status: "Status", provider: "Provedor", started: "Início", expires: "Vencimento", received: "Recebido", actionLabel: "Ação", actor: "Autor", reasonLabel: "Motivo", unknown: "Não informado", internal: "Interno", free: "Gratuito",
  },
  "en-US": {
    back: "Servers", title: "Guild management", configured: "Configured", installed: "Installed", plan: "Current plan", trial: "Trial", validUntil: "Validity", noExpiry: "No expiry", features: "Active features", usage: "Today’s usage (UTC)",
    manual: "Manual plan adjustment", manualDescription: "This action is audited and does not represent a payment charge.", action: "Action", grant: "Grant plan", change: "Change plan", extend: "Extend plan", revoke: "Revoke manual plan", product: "Product", duration: "Duration in days", reason: "Required reason", confirm: "I confirm I want to apply this manual change.", submit: "Apply change", applying: "Applying…", success: "Change applied and recorded in the audit log.", error: "Could not apply the change.",
    subscriptions: "Subscriptions", webhooks: "Payment events", audit: "Audit", empty: "No records found.", status: "Status", provider: "Provider", started: "Started", expires: "Expires", received: "Received", actionLabel: "Action", actor: "Actor", reasonLabel: "Reason", unknown: "Not provided", internal: "Internal", free: "Free",
  },
  "es-ES": { back: "Servidores", title: "Gestión de la guild", configured: "Configurada", installed: "Instalado", plan: "Plan actual", trial: "Prueba", validUntil: "Vigencia", noExpiry: "Sin vencimiento", features: "Funciones activas", usage: "Uso de hoy (UTC)", manual: "Ajuste manual del plan", manualDescription: "Esta acción se registra en auditoría y no realiza un cobro.", action: "Acción", grant: "Conceder plan", change: "Cambiar plan", extend: "Extender plan", revoke: "Revocar plan manual", product: "Producto", duration: "Duración en días", reason: "Motivo obligatorio", confirm: "Confirmo que deseo aplicar este cambio manual.", submit: "Aplicar cambio", applying: "Aplicando…", success: "Cambio aplicado y registrado en auditoría.", error: "No se pudo aplicar el cambio.", subscriptions: "Suscripciones", webhooks: "Eventos de pago", audit: "Auditoría", empty: "No se encontraron registros.", status: "Estado", provider: "Proveedor", started: "Inicio", expires: "Vencimiento", received: "Recibido", actionLabel: "Acción", actor: "Autor", reasonLabel: "Motivo", unknown: "No informado", internal: "Interno", free: "Gratis" },
  ru: { back: "Серверы", title: "Управление гильдией", configured: "Настроена", installed: "Установлен", plan: "Текущий план", trial: "Пробный период", validUntil: "Срок действия", noExpiry: "Бессрочно", features: "Активные функции", usage: "Использование сегодня (UTC)", manual: "Ручное изменение плана", manualDescription: "Действие записывается в журнал и не является платежом.", action: "Действие", grant: "Предоставить план", change: "Изменить план", extend: "Продлить план", revoke: "Отозвать ручной план", product: "Продукт", duration: "Срок в днях", reason: "Укажите причину", confirm: "Я подтверждаю ручное изменение.", submit: "Применить", applying: "Применение…", success: "Изменение применено и записано в журнал.", error: "Не удалось применить изменение.", subscriptions: "Подписки", webhooks: "События платежей", audit: "Журнал", empty: "Записи не найдены.", status: "Статус", provider: "Провайдер", started: "Начало", expires: "Истекает", received: "Получено", actionLabel: "Действие", actor: "Автор", reasonLabel: "Причина", unknown: "Не указано", internal: "Внутренний", free: "Бесплатный" },
  pl: { back: "Serwery", title: "Zarządzanie gildią", configured: "Skonfigurowana", installed: "Zainstalowano", plan: "Aktualny plan", trial: "Okres próbny", validUntil: "Ważność", noExpiry: "Bez terminu", features: "Aktywne funkcje", usage: "Dzisiejsze użycie (UTC)", manual: "Ręczna zmiana planu", manualDescription: "Ta operacja jest rejestrowana i nie oznacza pobrania płatności.", action: "Działanie", grant: "Przyznaj plan", change: "Zmień plan", extend: "Przedłuż plan", revoke: "Cofnij plan ręczny", product: "Produkt", duration: "Czas w dniach", reason: "Wymagany powód", confirm: "Potwierdzam zastosowanie tej zmiany.", submit: "Zastosuj zmianę", applying: "Stosowanie…", success: "Zmianę zastosowano i zapisano w audycie.", error: "Nie udało się zastosować zmiany.", subscriptions: "Subskrypcje", webhooks: "Zdarzenia płatności", audit: "Audyt", empty: "Nie znaleziono wpisów.", status: "Status", provider: "Dostawca", started: "Początek", expires: "Wygaśnięcie", received: "Otrzymano", actionLabel: "Działanie", actor: "Autor", reasonLabel: "Powód", unknown: "Nie podano", internal: "Wewnętrzny", free: "Bezpłatny" },
  tr: { back: "Sunucular", title: "Lonca yönetimi", configured: "Yapılandırıldı", installed: "Yüklü", plan: "Mevcut plan", trial: "Deneme", validUntil: "Geçerlilik", noExpiry: "Süresiz", features: "Etkin özellikler", usage: "Bugünkü kullanım (UTC)", manual: "Manuel plan düzenleme", manualDescription: "Bu işlem denetim kaydına alınır ve ödeme tahsil etmez.", action: "İşlem", grant: "Plan ver", change: "Planı değiştir", extend: "Planı uzat", revoke: "Manuel planı iptal et", product: "Ürün", duration: "Gün olarak süre", reason: "Gerekli neden", confirm: "Bu manuel değişikliği onaylıyorum.", submit: "Değişikliği uygula", applying: "Uygulanıyor…", success: "Değişiklik uygulandı ve denetim kaydına eklendi.", error: "Değişiklik uygulanamadı.", subscriptions: "Abonelikler", webhooks: "Ödeme olayları", audit: "Denetim", empty: "Kayıt bulunamadı.", status: "Durum", provider: "Sağlayıcı", started: "Başlangıç", expires: "Bitiş", received: "Alındı", actionLabel: "İşlem", actor: "Yapan", reasonLabel: "Neden", unknown: "Belirtilmedi", internal: "Dahili", free: "Ücretsiz" },
} as const;

const controlClass = "w-full rounded-xl border border-white/10 bg-black/20 px-3 py-2.5 text-sm text-white outline-none transition focus:border-violet-400/70";

function formatDate(value: unknown, language: Language) {
  if (!value) return text[language].noExpiry;
  const date = value instanceof Date ? value : new Date(String(value));
  if (Number.isNaN(date.getTime())) return text[language].unknown;
  const pad = (number: number) => String(number).padStart(2, "0");
  const day = pad(date.getUTCDate());
  const month = pad(date.getUTCMonth() + 1);
  const year = date.getUTCFullYear();
  const hours = date.getUTCHours();
  const minutes = pad(date.getUTCMinutes());
  return language === "en-US"
    ? `${month}/${day}/${year}, ${hours % 12 || 12}:${minutes} ${hours < 12 ? "AM" : "PM"} UTC`
    : `${day}/${month}/${year}, ${pad(hours)}:${minutes} UTC`;
}

function productName(product: unknown, language: Language) {
  if (!product || product === "FREE") return text[language].free;
  if (product === "EVENTS_MARKET") return "Events + Market";
  if (product === "KILLBOARD") return "Killboard";
  return "Premium";
}

export function AdminGuildDetail({ language, detail }: { language: Language; detail: Detail }) {
  const t = text[language];
  const guild = detail.guild;
  const billing = detail.billing;
  const guildId = String(guild.id ?? "");
  const installed = Boolean(guild.installedAt);
  const usage = [
    ["EVENTS_STARTED", dashboardText(language, "Eventos iniciados", "Events started", "Eventos iniciados", "Начатые события", "Rozpoczęte wydarzenia", "Başlatılan etkinlikler"), billing.usage.EVENTS_STARTED ?? 0, billing.features.includes("EVENTS") ? "∞" : String(FREE_EVENT_LIMIT)],
    ["KILLBOARD_NOTIFICATION", "Killboard", billing.usage.KILLBOARD_NOTIFICATION ?? 0, billing.features.includes("KILLBOARD") ? "∞" : String(FREE_KILLBOARD_LIMIT)],
    ["MARKET_QUERY", "Market", billing.usage.MARKET_QUERY ?? 0, "∞"],
  ];

  return <div className="space-y-7">
    <Link href="/admin/guilds" className="inline-flex items-center gap-2 text-sm font-semibold text-slate-400 transition hover:text-white"><ArrowLeft className="h-4 w-4" />{t.back}</Link>
    <div className="flex flex-col justify-between gap-5 rounded-3xl border border-white/8 bg-[#11131a] p-6 shadow-[0_20px_55px_rgba(0,0,0,.25)] sm:p-8 lg:flex-row lg:items-start">
      <div><p className="text-xs font-bold uppercase tracking-[.18em] text-violet-300">Backoffice / Guild</p><h1 className="mt-2 text-3xl font-bold text-white">{String(guild.guildName ?? guildId)}</h1><p className="mt-2 text-sm text-slate-500">{guildId}</p><div className="mt-4 flex flex-wrap gap-2"><Badge tone="emerald" label={t.configured} /><Badge tone={installed ? "amber" : "slate"} label={installed ? t.installed : dashboardText(language, "Sem presença registrada", "No recorded installation", "Sin instalación registrada", "Нет записи об установке", "Brak zapisanej instalacji", "Kayıtlı kurulum yok")} />{billing.isTrial && <Badge tone="violet" label={t.trial} />}</div></div>
      <div className="grid grid-cols-2 gap-3 sm:min-w-[330px]"><Info label={t.plan} value={productName(billing.plan, language)} /><Info label={t.validUntil} value={formatDate(billing.validUntil, language)} /></div>
    </div>

    <div className="grid gap-5 xl:grid-cols-[minmax(0,1.35fr)_minmax(340px,.65fr)]">
      <div className="space-y-5">
        <section className="rounded-2xl border border-white/8 bg-[#11131a] p-5"><h2 className="flex items-center gap-2 font-bold text-white"><Database className="h-4 w-4 text-violet-300" />{t.usage}</h2><div className="mt-5 grid gap-3 sm:grid-cols-3">{usage.map(([key, label, used, limit]) => <div key={String(key)} className="rounded-xl border border-white/8 bg-black/15 p-4"><p className="text-xs text-slate-500">{label}</p><p className="mt-2 text-2xl font-bold text-white">{used}<span className="text-sm font-medium text-slate-500">/{limit}</span></p></div>)}</div></section>
        <section className="rounded-2xl border border-white/8 bg-[#11131a] p-5"><h2 className="flex items-center gap-2 font-bold text-white"><ShieldCheck className="h-4 w-4 text-emerald-300" />{t.features}</h2><div className="mt-4 flex flex-wrap gap-2">{billing.features.length ? billing.features.map((feature) => <Badge key={feature} tone="emerald" label={feature} />) : <span className="text-sm text-slate-500">{t.free}</span>}</div></section>
        <RecordTable language={language} title={t.subscriptions} icon={<CreditCard className="h-4 w-4 text-violet-300" />} rows={detail.subscriptions} columns={["product", "provider", "status", "duration", "currentPeriodStart", "currentPeriodEnd"]} />
        {detail.webhookEvents.length > 0 && <RecordTable language={language} title={t.webhooks} icon={<CalendarClock className="h-4 w-4 text-amber-300" />} rows={detail.webhookEvents} columns={["provider", "eventType", "status", "receivedAt"]} />}
        <RecordTable language={language} title={t.audit} icon={<History className="h-4 w-4 text-sky-300" />} rows={detail.audit} columns={["action", "actorDiscordUserId", "reason", "createdAt"]} />
      </div>
      <ManualPlanForm language={language} guildId={guildId} />
    </div>
  </div>;
}

function Info({ label, value }: { label: string; value: string }) { return <div className="rounded-xl border border-white/8 bg-black/15 p-4"><p className="text-xs text-slate-500">{label}</p><p className="mt-1 truncate text-sm font-bold text-white" title={value}>{value}</p></div>; }
function Badge({ label, tone }: { label: string; tone: "emerald" | "amber" | "violet" | "slate" }) { const styles = { emerald: "border-emerald-400/30 bg-emerald-400/10 text-emerald-200", amber: "border-amber-400/30 bg-amber-400/10 text-amber-100", violet: "border-violet-400/30 bg-violet-400/10 text-violet-100", slate: "border-slate-400/20 bg-slate-400/10 text-slate-300" }[tone]; return <span className={`rounded-full border px-2.5 py-1 text-xs font-semibold ${styles}`}>{label}</span>; }

function RecordTable({ language, title, icon, rows, columns }: { language: Language; title: string; icon: React.ReactNode; rows: Array<Record<string, unknown>>; columns: string[] }) {
  const t = text[language];
  function formatDuration(row: Record<string, unknown>) {
    const months = Number(row.durationMonths);
    const start = row.currentPeriodStart ? new Date(String(row.currentPeriodStart)) : null;
    const end = row.currentPeriodEnd ? new Date(String(row.currentPeriodEnd)) : null;
    const days = start && end && !Number.isNaN(start.getTime()) && !Number.isNaN(end.getTime())
      ? Math.max(0, Math.round((end.getTime() - start.getTime()) / 86_400_000))
      : Number(row.metadata && typeof row.metadata === "object" ? (row.metadata as Record<string, unknown>).durationDays : NaN);
    const monthLabel = months === 1
      ? dashboardText(language, "1 mês", "1 month", "1 mes", "1 месяц", "1 miesiąc", "1 ay")
      : months === 6
        ? dashboardText(language, "6 meses", "6 months", "6 meses", "6 месяцев", "6 miesięcy", "6 ay")
        : months === 12
          ? dashboardText(language, "12 meses", "12 months", "12 meses", "12 месяцев", "12 miesięcy", "12 ay")
          : null;
    const dayLabel = Number.isFinite(days) && days > 0
      ? `${days} ${dashboardText(language, "dias", "days", "días", "дней", "dni", "gün")}`
      : null;
    return [monthLabel, dayLabel].filter(Boolean).join(" · ") || t.unknown;
  }
  return <section className="overflow-hidden rounded-2xl border border-white/8 bg-[#11131a]"><div className="flex items-center gap-2 border-b border-white/8 px-5 py-4 font-bold text-white">{icon}{title}<span className="ml-auto text-xs font-normal text-slate-500">{rows.length}</span></div>{rows.length ? <div className="overflow-x-auto"><table className="w-full min-w-[600px] text-left text-xs"><thead className="bg-black/15 text-slate-500"><tr>{columns.map((column) => <th className="px-4 py-3 font-semibold" key={column}>{column === "duration" ? dashboardText(language, "Duração", "Duration", "Duración", "Срок", "Czas trwania", "Süre") : column}</th>)}</tr></thead><tbody className="divide-y divide-white/6">{rows.map((row, index) => <tr key={String(row.id ?? index)}>{columns.map((column) => {
    const isDate = column.endsWith("At") || column.endsWith("End") || column.endsWith("Start");
    const value = column === "duration" ? formatDuration(row) : isDate ? formatDate(row[column], language) : String(row[column] ?? t.unknown);
    return <td className="max-w-[220px] truncate px-4 py-3 text-slate-300" title={value} key={column}>{value}</td>;
  })}</tr>)}</tbody></table></div> : <p className="p-5 text-sm text-slate-500">{t.empty}</p>}</section>;
}

function ManualPlanForm({ language, guildId }: { language: Language; guildId: string }) {
  const t = text[language];
  const router = useRouter();
  const [action, setAction] = useState<Action>("grant");
  const [durationDays, setDurationDays] = useState("30");
  const [reason, setReason] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const [state, setState] = useState<"idle" | "loading" | "success" | "error">("idle");
  const [errorCode, setErrorCode] = useState("");
  const needsDays = !["revoke", "revoke_trial", "end_premium"].includes(action);
  const canSubmit = reason.trim().length > 0 && confirmed && (!needsDays || Number(durationDays) >= 1);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!canSubmit) return;
    setState("loading");
    try {
      const response = await fetch(`/api/admin/guilds/${guildId}/manual-plan`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, product: action === "grant" || action === "change" ? "BUNDLE" : undefined, durationDays: needsDays ? Number(durationDays) : undefined, reason: reason.trim() }),
      });
      if (!response.ok) {
        const data = await response.json().catch(() => null);
        throw new Error(data?.error ?? "unknown");
      }
      setState("success"); setReason(""); setConfirmed(false); router.refresh();
    } catch (error) {
      setErrorCode(error instanceof Error ? error.message : "unknown"); setState("error");
    }
  };
  const errors: Record<string, string> = {
    no_active_manual_plan: dashboardText(language, "Não há plano manual ativo para esta ação.", "No active manual plan is available for this action.", "No hay un plan manual activo para esta acción.", "Для этого действия нет активного ручного плана.", "Brak aktywnego planu ręcznego dla tej operacji.", "Bu işlem için etkin manuel plan yok."),
    no_active_trial: dashboardText(language, "Não há teste gratuito ativo para encerrar.", "There is no active trial to end.", "No hay una prueba activa para finalizar.", "Нет активного пробного периода для завершения.", "Brak aktywnego okresu próbnego do zakończenia.", "Sonlandırılacak etkin deneme yok."),
    no_active_premium: dashboardText(language, "Não há acesso Premium ativo para encerrar.", "There is no active Premium access to end.", "No hay acceso Premium activo para finalizar.", "Нет активного Premium-доступа для завершения.", "Brak aktywnego dostępu Premium do zakończenia.", "Sonlandırılacak etkin Premium erişimi yok."),
    pending_payment: dashboardText(language, "Há um pagamento pendente para este servidor.", "There is a pending payment for this server.", "Hay un pago pendiente para este servidor.", "Для этого сервера есть ожидающий платёж.", "Dla tego serwera istnieje oczekująca płatność.", "Bu sunucu için bekleyen ödeme var."),
    active_paid_plan: dashboardText(language, "Este servidor possui plano pago ativo. Encerre o acesso antes de conceder ou alterar um plano manual.", "This server has an active paid plan. End access before granting or changing a manual plan.", "Este servidor tiene un plan de pago activo. Finaliza el acceso antes de conceder o cambiar un plan manual.", "На сервере активен оплаченный план. Завершите доступ перед выдачей или изменением ручного плана.", "Serwer ma aktywny płatny plan. Zakończ dostęp przed przyznaniem lub zmianą planu ręcznego.", "Bu sunucunun etkin ücretli planı var. Manuel plan vermeden veya değiştirmeden önce erişimi sonlandırın."),
  };
  return <aside className="h-fit rounded-2xl border border-violet-400/20 bg-gradient-to-b from-violet-500/[.12] to-[#11131a] p-5">
    <h2 className="flex items-center gap-2 font-bold text-white"><ShieldAlert className="h-4 w-4 text-violet-200" />{t.manual}</h2>
    <p className="mt-2 text-sm leading-6 text-slate-400">{t.manualDescription}</p>
    <form onSubmit={submit} className="mt-5 space-y-4">
      <Field label={t.action}><select value={action} onChange={(event) => { setAction(event.target.value as Action); setConfirmed(false); setState("idle"); }} className={controlClass}>
        <option value="grant">{t.grant}</option><option value="change">{t.change}</option><option value="extend">{t.extend}</option><option value="revoke">{t.revoke}</option>
        <option value="revoke_trial">{dashboardText(language, "Encerrar teste gratuito", "End free trial", "Finalizar prueba gratuita", "Завершить пробный период", "Zakończ okres próbny", "Ücretsiz denemeyi sonlandır")}</option>
        <option value="end_premium">{dashboardText(language, "Encerrar acesso Premium", "End Premium access", "Finalizar acceso Premium", "Завершить Premium-доступ", "Zakończ dostęp Premium", "Premium erişimini sonlandır")}</option>
      </select></Field>
      {(action === "grant" || action === "change") && <Field label={t.product}><div className={controlClass}>Premium</div></Field>}
      {action === "end_premium" && <p className="rounded-xl border border-amber-400/30 bg-amber-400/10 p-3 text-xs text-amber-100">{dashboardText(language, "Encerra o acesso ativo, inclusive pago e trial. Esta ação não faz estorno; pagamentos devem ser tratados no Asaas.", "Ends active access, including paid plans and trials. This does not issue a refund; payments must be handled in Asaas.", "Finaliza el acceso activo, incluidos planes de pago y pruebas. Esta acción no reembolsa; gestiona los pagos en Asaas.", "Завершает активный доступ, включая оплаченные планы и пробные периоды. Возврат не выполняется; платежи обрабатываются в Asaas.", "Kończy aktywny dostęp, także płatny i próbny. Nie dokonuje zwrotu; płatności należy obsłużyć w Asaas.", "Ücretli plan ve deneme dahil aktif erişimi sonlandırır. Bu işlem para iadesi yapmaz; ödemeleri Asaas üzerinden yönetin.")}</p>}
      {needsDays && <Field label={t.duration}><input value={durationDays} onChange={(event) => setDurationDays(event.target.value)} min="1" max="3650" type="number" className={controlClass} /></Field>}
      <Field label={t.reason}><textarea value={reason} onChange={(event) => setReason(event.target.value)} maxLength={500} required rows={4} className={`${controlClass} resize-y`} /></Field>
      <label className="flex cursor-pointer gap-2 text-xs leading-5 text-slate-300"><input checked={confirmed} onChange={(event) => setConfirmed(event.target.checked)} type="checkbox" className="mt-1 accent-violet-400" />{t.confirm}</label>
      {state === "success" && <p className="flex gap-2 text-xs text-emerald-200"><CheckCircle2 className="h-4 w-4 shrink-0" />{t.success}</p>}
      {state === "error" && <p className="flex gap-2 text-xs text-rose-200"><XCircle className="h-4 w-4 shrink-0" />{errors[errorCode] ?? t.error}</p>}
      <button disabled={!canSubmit || state === "loading"} className="flex w-full items-center justify-center gap-2 rounded-xl bg-violet-500 px-4 py-3 text-sm font-bold text-white transition hover:bg-violet-400 disabled:cursor-not-allowed disabled:opacity-45">{state === "loading" && <LoaderCircle className="h-4 w-4 animate-spin" />}{state === "loading" ? t.applying : t.submit}</button>
    </form>
  </aside>;
}
function Field({ label, children }: { label: string; children: React.ReactNode }) { return <label className="block text-xs font-semibold text-slate-300"><span className="mb-1.5 block">{label}</span>{children}</label>; }
