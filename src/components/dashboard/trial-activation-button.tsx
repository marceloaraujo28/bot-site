"use client";

import { LoaderCircle, Sparkles } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Locale } from "@/config/i18n.config";
import { dashboardText } from "./messages";
import { notifyDashboardAuthFailure } from "./dashboard-auth-expiry";

type TrialActivationButtonProps = {
  guildId: string;
  language: Locale;
  compact?: boolean;
  onResult?: (result: "activated" | "already_used" | "paid_subscription" | "pending_payment" | "error") => void;
};

type TrialResult = "activated" | "already_used" | "paid_subscription" | "pending_payment" | "error";

export function TrialActivationButton({
  guildId,
  language,
  compact = false,
  onResult,
}: TrialActivationButtonProps) {
  const router = useRouter();
  const [isActivating, setIsActivating] = useState(false);
  const [compactResult, setCompactResult] = useState<TrialResult | null>(null);

  function report(result: TrialResult) {
    onResult?.(result);
    if (compact) setCompactResult(result === "activated" ? null : result);
  }

  async function activateTrial() {
    setIsActivating(true);
    try {
      const response = await fetch(`/api/dashboard/guilds/${guildId}/trial`, { method: "POST" });
      if (await notifyDashboardAuthFailure(response)) throw new Error("authentication_required");
      const data = (await response.json().catch(() => null)) as {
        activated?: boolean;
        reason?: "already_used" | "paid_subscription" | "pending_payment";
      } | null;

      if (!response.ok) throw new Error("Trial activation failed");
      if (data?.activated) {
        report("activated");
        router.refresh();
      } else {
        report(data?.reason ?? "already_used");
        router.refresh();
      }
    } catch {
      report("error");
      router.refresh();
    } finally {
      setIsActivating(false);
    }
  }

  const button = (
    <button
      type="button"
      disabled={isActivating}
      onClick={activateTrial}
      className={compact
        ? "inline-flex shrink-0 items-center justify-center gap-2 whitespace-nowrap rounded-lg bg-white px-3 py-1.5 text-xs font-bold text-[#24203d] transition hover:bg-violet-100 disabled:cursor-wait disabled:opacity-70"
        : "inline-flex items-center gap-2 rounded-xl bg-violet-500 px-4 py-2.5 text-sm font-bold text-white transition hover:bg-violet-400 disabled:cursor-wait disabled:opacity-70"}
    >
      {isActivating ? <LoaderCircle className="h-4 w-4 animate-spin" /> : <Sparkles className="h-4 w-4" />}
      {isActivating
        ? dashboardText(language, "Ativando...", "Activating...", "Activando...", "Активация...", "Aktywowanie...", "Etkinleştiriliyor...")
        : dashboardText(language, "Ativar 7 dias grátis", "Activate 7 free days", "Activar 7 días gratis", "Активировать 7 бесплатных дней", "Aktywuj 7 dni za darmo", "7 günlük ücretsiz denemeyi başlat")}
    </button>
  );

  if (!compact) return button;

  const compactMessage = compactResult === "pending_payment"
    ? dashboardText(language, "Pagamento em processamento. Aguarde antes de ativar o teste.", "Payment processing. Wait before activating the trial.", "Pago en proceso. Espera antes de activar la prueba.", "Платёж обрабатывается. Дождитесь завершения перед активацией.", "Płatność jest przetwarzana. Poczekaj przed aktywacją okresu próbnego.", "Ödeme işleniyor. Denemeyi etkinleştirmeden önce bekleyin.")
    : compactResult === "already_used"
      ? dashboardText(language, "Esta guild já utilizou o teste gratuito.", "This guild has already used the free trial.", "Este servidor ya utilizó la prueba gratuita.", "Сервер уже использовал пробный период.", "Ten serwer wykorzystał już okres próbny.", "Bu sunucu ücretsiz denemeyi zaten kullandı.")
      : compactResult === "paid_subscription"
        ? dashboardText(language, "Esta guild já possui uma assinatura ativa.", "This guild already has an active subscription.", "Este servidor ya tiene una suscripción activa.", "На сервере уже есть активная подписка.", "Ten serwer ma już aktywną subskrypcję.", "Bu sunucuda zaten etkin abonelik var.")
        : compactResult === "error"
          ? dashboardText(language, "Não foi possível ativar agora. Tente novamente.", "Could not activate right now. Try again.", "No se pudo activar ahora. Inténtalo de nuevo.", "Не удалось активировать. Попробуйте снова.", "Nie udało się aktywować. Spróbuj ponownie.", "Şu anda etkinleştirilemedi. Tekrar deneyin.")
          : null;

  return <div className="flex min-w-0 flex-col items-end gap-1">{button}{compactMessage && <span role="status" className="max-w-64 text-right text-[10px] leading-4 text-amber-100/90">{compactMessage}</span>}</div>;
}
