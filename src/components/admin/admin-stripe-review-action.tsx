"use client";

import type { Locale } from "@/config/i18n.config";
import { dashboardText } from "@/components/dashboard/messages";
import { useRouter } from "next/navigation";
import { useState } from "react";

export function AdminStripeReviewAction({ orderId, language }: { orderId: string; language: Locale }) {
  const router = useRouter();
  const [note, setNote] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const t = (pt: string, en: string, es: string, ru: string, pl: string, tr: string) => dashboardText(language, pt, en, es, ru, pl, tr);

  async function resolve() {
    if (!note.trim() || !confirmed || busy) return;
    setBusy(true);
    setMessage(null);
    try {
      const response = await fetch(`/api/admin/stripe/sales/${encodeURIComponent(orderId)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "resolve", note: note.trim(), confirmed: true }),
      });
      const result = await response.json() as { error?: string };
      if (!response.ok) {
        setMessage(result.error === "refund_in_progress"
          ? t("Há um estorno em andamento. Aguarde a confirmação antes de resolver a revisão.", "A refund is in progress. Wait for confirmation before resolving the review.", "Hay un reembolso en curso. Espera la confirmación antes de resolver la revisión.", "Возврат выполняется. Дождитесь подтверждения перед закрытием проверки.", "Zwrot jest w toku. Poczekaj na potwierdzenie przed zamknięciem weryfikacji.", "İade işlemi sürüyor. İncelemeyi çözmeden önce onayı bekleyin.")
          : result.error === "review_not_open"
            ? t("Esta revisão já foi encerrada ou não está aberta.", "This review is already closed or is not open.", "Esta revisión ya está cerrada o no está abierta.", "Проверка уже закрыта или не открыта.", "Ta weryfikacja jest już zamknięta lub nie jest otwarta.", "Bu inceleme zaten kapalı veya açık değil.")
            : t("Não foi possível resolver a revisão. Tente novamente.", "Could not resolve the review. Try again.", "No se pudo resolver la revisión. Inténtalo de nuevo.", "Не удалось закрыть проверку. Повторите попытку.", "Nie udało się rozwiązać weryfikacji. Spróbuj ponownie.", "İnceleme çözülemedi. Tekrar deneyin."));
        return;
      }
      setMessage(t("Revisão marcada como resolvida.", "Review marked as resolved.", "Revisión marcada como resuelta.", "Проверка отмечена как решённая.", "Weryfikację oznaczono jako rozwiązaną.", "İnceleme çözüldü olarak işaretlendi."));
      router.refresh();
    } catch {
      setMessage(t("Não foi possível resolver a revisão. Verifique a conexão e tente novamente.", "Could not resolve the review. Check your connection and try again.", "No se pudo resolver la revisión. Comprueba la conexión e inténtalo de nuevo.", "Не удалось закрыть проверку. Проверьте подключение и повторите попытку.", "Nie udało się rozwiązać weryfikacji. Sprawdź połączenie i spróbuj ponownie.", "İnceleme çözülemedi. Bağlantınızı kontrol edip tekrar deneyin."));
    } finally {
      setBusy(false);
    }
  }

  return <section className="space-y-3 rounded-xl border border-amber-300/20 bg-amber-300/[.035] p-4">
    <div>
      <h3 className="font-bold text-amber-100">{t("Ação de revisão", "Review action", "Acción de revisión", "Действие проверки", "Działanie weryfikacyjne", "İnceleme işlemi")}</h3>
      <p className="mt-1 text-xs text-slate-400">{t("Resolver a revisão só registra sua decisão. Não altera o estorno, o status do pagamento, o Premium ou a renovação.", "Resolving the review records your decision only. It does not change the refund, payment status, Premium access, or renewal.", "Resolver la revisión solo registra tu decisión. No cambia el reembolso, el estado del pago, Premium ni la renovación.", "Закрытие проверки только фиксирует ваше решение. Оно не меняет возврат, статус платежа, Premium или продление.", "Rozwiązanie weryfikacji zapisuje tylko Twoją decyzję. Nie zmienia zwrotu, statusu płatności, Premium ani odnowienia.", "İncelemeyi çözmek yalnızca kararınızı kaydeder. İadeyi, ödeme durumunu, Premium erişimini veya yenilemeyi değiştirmez.")}</p>
    </div>
    <label className="block text-xs text-slate-400">{t("Nota obrigatória para auditoria", "Required audit note", "Nota obligatoria para auditoría", "Обязательная заметка для аудита", "Wymagana notatka audytowa", "Denetim için zorunlu not")}<textarea value={note} onChange={(event) => setNote(event.target.value)} rows={2} maxLength={1000} className="mt-1 block w-full rounded-lg border border-white/10 bg-black/30 px-3 py-2 text-sm text-white" /></label>
    <label className="flex items-start gap-2 text-xs text-slate-300"><input type="checkbox" checked={confirmed} onChange={(event) => setConfirmed(event.target.checked)} className="mt-0.5 accent-amber-300" />{t("Confirmo que conferi esta ocorrência e quero marcar a revisão como resolvida.", "I confirm that I reviewed this case and want to mark the review resolved.", "Confirmo que revisé este caso y quiero marcar la revisión como resuelta.", "Подтверждаю, что проверил этот случай и хочу закрыть проверку.", "Potwierdzam sprawdzenie sprawy i chcę oznaczyć weryfikację jako rozwiązaną.", "Bu durumu incelediğimi ve incelemeyi çözülmüş olarak işaretlemek istediğimi onaylıyorum.")}</label>
    {message && <p role="status" className="text-sm text-amber-100">{message}</p>}
    <button type="button" disabled={!confirmed || !note.trim() || busy} onClick={() => void resolve()} className="rounded-lg bg-white/5 px-3 py-2 text-sm font-semibold text-slate-200 hover:bg-white/10 disabled:cursor-not-allowed disabled:opacity-40">{busy ? t("Salvando…", "Saving…", "Guardando…", "Сохранение…", "Zapisywanie…", "Kaydediliyor…") : t("Marcar como resolvido", "Mark resolved", "Marcar como resuelto", "Отметить решённым", "Oznacz jako rozwiązane", "Çözüldü olarak işaretle")}</button>
  </section>;
}
