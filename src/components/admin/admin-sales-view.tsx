"use client";

import { AdminMetricCard } from "@/components/admin/admin-cards";
import { dashboardText } from "@/components/dashboard/messages";
import type { Locale } from "@/config/i18n.config";
import type { AdminSaleFilter, AdminSaleOrder } from "@/lib/admin-backoffice";
import { AlertTriangle, CalendarClock, CheckCircle2, ChevronRight, CircleDollarSign, Eye, RotateCcw, X } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";

type SalesTotals = {
  grossCents: string;
  refundedCents: string;
  netCents: string;
  paidCount: string;
  unaccountableCount: string;
  pendingCount: string;
  reviewCount: string;
  refundedCount: string;
  expiredCount: string;
};

type SaleDetail = {
  order: Record<string, unknown>;
  refunds: Array<Record<string, unknown>>;
  timeline: Array<Record<string, unknown>>;
};

type SaleAction = "approve" | "resolve" | "refund" | "close_uncertain";

const filters: AdminSaleFilter[] = ["all", "paid", "pending", "review", "refunded", "expired"];

export function AdminSalesView({ language, filter, totals, orders }: {
  language: Locale;
  filter: AdminSaleFilter;
  totals: SalesTotals;
  orders: AdminSaleOrder[];
}) {
  const router = useRouter();
  const dialog = useRef<HTMLDialogElement>(null);
  const [selectedOrder, setSelectedOrder] = useState<AdminSaleOrder | null>(null);
  const [detail, setDetail] = useState<SaleDetail | null>(null);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const detailRequestSequence = useRef(0);
  const refundIdempotencyKey = useRef<string | null>(null);
  const [saleAction, setSaleAction] = useState<SaleAction | null>(null);
  const [actionText, setActionText] = useState("");
  const [actionAmountCents, setActionAmountCents] = useState(0);
  const [confirmAction, setConfirmAction] = useState(false);
  const [actionBusy, setActionBusy] = useState(false);
  const [actionMessage, setActionMessage] = useState<string | null>(null);
  const t = (pt: string, en: string, es: string, ru: string, pl: string, tr: string) => dashboardText(language, pt, en, es, ru, pl, tr);

  useEffect(() => {
    const element = dialog.current;
    if (!element) return;
    if (selectedOrder && !element.open) element.showModal();
    if (!selectedOrder && element.open) element.close();
  }, [selectedOrder]);

  async function openDetail(order: AdminSaleOrder) {
    const requestSequence = ++detailRequestSequence.current;
    const orderId = order.id;
    setSelectedOrder(order);
    setDetail(null);
    setFailed(false);
    setLoading(true);
    try {
      const response = await fetch(`/api/admin/sales/${encodeURIComponent(orderId)}`, { cache: "no-store" });
      if (!response.ok) throw new Error("detail_unavailable");
      const result = await response.json() as SaleDetail;
      if (detailRequestSequence.current === requestSequence && result.order.id === orderId) setDetail(result);
    } catch {
      if (detailRequestSequence.current === requestSequence) setFailed(true);
    } finally {
      if (detailRequestSequence.current === requestSequence) setLoading(false);
    }
  }

  function closeDetail() {
    detailRequestSequence.current += 1;
    setSelectedOrder(null);
    setDetail(null);
    setLoading(false);
    setSaleAction(null);
    setActionText("");
    setConfirmAction(false);
    setActionMessage(null);
  }

  function beginAction(action: SaleAction) {
    if (!detail) return;
    const externallyConfirmedRefund = detail.order.hasExternalFullRefundWithoutId === true && detail.order.reviewReason === "REFUND_OR_DISPUTE" && detail.order.status === "REFUNDED";
    if (externallyConfirmedRefund && action !== "resolve") return;
    if (action === "refund" && !canRequestRefund(detail)) return;
    setSaleAction(action);
    setActionText("");
    setConfirmAction(false);
    setActionMessage(null);
    if (action === "refund") {
      refundIdempotencyKey.current ??= window.crypto.randomUUID();
      setActionAmountCents(availableRefundCents(detail));
    } else refundIdempotencyKey.current = null;
  }

  async function submitSaleAction(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selectedOrder || !saleAction || !confirmAction || actionBusy) return;
    setActionBusy(true);
    setActionMessage(null);
    try {
      const payload = saleAction === "approve" || saleAction === "close_uncertain" ? { action: saleAction, reason: actionText }
        : saleAction === "resolve" ? { action: saleAction, note: actionText }
          : { action: saleAction, reason: actionText, amountCents: actionAmountCents, idempotencyKey: refundIdempotencyKey.current };
      if (saleAction === "close_uncertain") Object.assign(payload, { confirmed: true });
      const response = await fetch(`/api/admin/sales/${encodeURIComponent(selectedOrder.id)}`, {
        method: "POST", cache: "no-store", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload),
      });
      const body = await response.json() as { error?: string; result?: { status?: string; uncertain?: boolean } };
      if (!response.ok) throw new Error(body.error ?? "sales_action_unavailable");
      if (saleAction === "refund" && body.result?.status === "FAILED") {
        refundIdempotencyKey.current = null;
        setActionMessage(t("O Asaas recusou a solicitação. Nenhum estorno foi contabilizado; a revisão permanece aberta.", "Asaas rejected the request. No refund was counted; review remains open.", "Asaas rechazó la solicitud. No se contabilizó ningún reembolso; la revisión sigue abierta.", "Asaas отклонил запрос. Возврат не учтён; проверка остаётся открытой.", "Asaas odrzucił żądanie. Zwrot nie został rozliczony; weryfikacja pozostaje otwarta.", "Asaas isteği reddetti. İade sayılmadı; inceleme açık kaldı."));
      } else if (saleAction === "refund") {
        setActionMessage(body.result?.uncertain
          ? t("Resultado inconclusivo. A operação permanece em processamento e não será reenviada automaticamente.", "Result is inconclusive. The operation remains processing and will not be resent automatically.", "Resultado inconcluso. La operación sigue en proceso y no se reenviará automáticamente.", "Результат неясен. Операция остаётся в обработке и не будет отправлена повторно автоматически.", "Wynik nie jest rozstrzygający. Operacja pozostaje w toku i nie zostanie automatycznie ponowiona.", "Sonuç kesin değil. İşlem sürüyor ve otomatik olarak yeniden gönderilmeyecek.")
          : t("Solicitação registrada. O estorno só será contabilizado após confirmação do Asaas.", "Request recorded. The refund will count only after Asaas confirms it.", "Solicitud registrada. El reembolso contará solo tras la confirmación de Asaas.", "Запрос записан. Возврат будет учтён только после подтверждения Asaas.", "Żądanie zapisano. Zwrot zostanie rozliczony dopiero po potwierdzeniu Asaas.", "İstek kaydedildi. İade yalnızca Asaas onayından sonra sayılacak."));
      } else if (saleAction === "close_uncertain") {
        setActionMessage(t("Pedido encerrado. A guild pode iniciar outro pagamento.", "Order closed. The guild can start another payment.", "Pedido cerrado. El servidor puede iniciar otro pago.", "Заказ закрыт. Гильдия может начать новую оплату.", "Zamówienie zamknięte. Gildia może rozpocząć nową płatność.", "Sipariş kapatıldı. Sunucu yeni ödeme başlatabilir."));
      } else {
        setActionMessage(t("Ação concluída.", "Action completed.", "Acción completada.", "Действие выполнено.", "Działanie zakończone.", "İşlem tamamlandı."));
      }
      const refreshed = await fetch(`/api/admin/sales/${encodeURIComponent(selectedOrder.id)}`, { cache: "no-store" });
      if (refreshed.ok) setDetail(await refreshed.json() as SaleDetail);
      router.refresh();
    } catch (error) {
      const code = error instanceof Error ? error.message : "sales_action_unavailable";
      const localized = actionErrorLabel(code, t);
      setActionMessage(localized);
    } finally { setActionBusy(false); }
  }

  function actionErrorLabel(code: string, translate: typeof t) {
    const messages: Record<string, string> = {
      review_not_open: translate("A revisão já não está aberta. Atualize os detalhes.", "Review is no longer open. Refresh the details.", "La revisión ya no está abierta. Actualiza los detalles.", "Проверка больше не открыта. Обновите детали.", "Weryfikacja nie jest już otwarta. Odśwież szczegóły.", "İnceleme artık açık değil. Ayrıntıları yenileyin."),
      active_premium: translate("A guild já tem Premium ou trial ativo; o plano não foi criado.", "The guild already has active Premium or a trial; no plan was created.", "El servidor ya tiene Premium o prueba activa; no se creó el plan.", "У гильдии уже есть Premium или активный пробный период; план не создан.", "Gildia ma już aktywny Premium lub okres próbny; planu nie utworzono.", "Sunucuda zaten aktif Premium veya deneme var; plan oluşturulmadı."),
      payment_not_eligible: translate("O estado financeiro não permite esta ação.", "The financial state does not allow this action.", "El estado financiero no permite esta acción.", "Финансовое состояние не позволяет выполнить это действие.", "Stan finansowy nie pozwala na tę operację.", "Finansal durum bu işleme izin vermiyor."),
      refund_limit_exceeded: translate("O estorno ultrapassa o valor ainda disponível.", "The refund exceeds the remaining refundable amount.", "El reembolso supera el importe disponible.", "Сумма возврата превышает доступный остаток.", "Zwrot przekracza dostępną kwotę.", "İade tutarı kalan kullanılabilir tutarı aşıyor."),
      refund_in_progress: translate("Já existe um estorno em processamento para este pedido.", "A refund is already processing for this order.", "Ya hay un reembolso en proceso para este pedido.", "По этому заказу уже обрабатывается возврат.", "Zwrot dla tego zamówienia jest już przetwarzany.", "Bu sipariş için zaten bir iade işleniyor."),
      uncertain_order_not_eligible: translate("O pedido mudou ou possui uma cobrança vinculada; atualize os detalhes antes de agir.", "The order changed or has a linked checkout/payment; refresh the details before acting.", "El pedido cambió o tiene un checkout/pago vinculado; actualiza los detalles antes de actuar.", "Заказ изменился или связан с оплатой; обновите данные перед действием.", "Zamówienie uległo zmianie lub ma powiązaną płatność; odśwież szczegóły.", "Sipariş değişti veya bağlı ödeme var; işlemden önce ayrıntıları yenileyin."),
      amount_mismatch_not_refundable: translate("Há divergência de valor; não é seguro calcular o estorno.", "An amount mismatch prevents safe refund calculation.", "Hay una discrepancia de importe; no se puede calcular el reembolso con seguridad.", "Расхождение суммы не позволяет безопасно рассчитать возврат.", "Rozbieżność kwoty uniemożliwia bezpieczne obliczenie zwrotu.", "Tutar uyuşmazlığı güvenli iade hesaplamasını engelliyor."),
    };
    return messages[code] ?? translate("Não foi possível concluir a ação. Atualize e tente novamente.", "Could not complete the action. Refresh and try again.", "No se pudo completar la acción. Actualiza e inténtalo de nuevo.", "Не удалось выполнить действие. Обновите страницу и повторите.", "Nie udało się wykonać działania. Odśwież i spróbuj ponownie.", "İşlem tamamlanamadı. Yenileyip tekrar deneyin.");
  }

  const money = (cents: number | string | unknown) => {
    const amount = Number(cents ?? 0);
    return new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" }).format((Number.isFinite(amount) ? amount : 0) / 100);
  };
  const date = (value: unknown) => {
    if (!value) return "—";
    const parsed = value instanceof Date ? value : new Date(String(value));
    if (Number.isNaN(parsed.getTime())) return "—";
    return `${new Intl.DateTimeFormat(language, { dateStyle: "medium", timeStyle: "short", timeZone: "UTC" }).format(parsed)} UTC`;
  };
  const filterLabel = (key: AdminSaleFilter) => ({
    all: t("Todos", "All", "Todos", "Все", "Wszystkie", "Tümü"),
    paid: t("Pagos", "Paid", "Pagados", "Оплачено", "Opłacone", "Ödenen"),
    pending: t("Pendentes", "Pending", "Pendientes", "Ожидают", "Oczekujące", "Bekleyen"),
    review: t("Revisão", "Review", "Revisión", "Проверка", "Weryfikacja", "İnceleme"),
    refunded: t("Estornados", "Refunded", "Reembolsados", "Возвращено", "Zwrócone", "İade edilen"),
    expired: t("Expirados", "Expired", "Vencidos", "Истекло", "Wygasłe", "Süresi dolan"),
  })[key];
  const statusLabel = (status: string) => ({
    CREATING: t("Criando", "Creating", "Creando", "Создание", "Tworzenie", "Oluşturuluyor"),
    PENDING: t("Pendente", "Pending", "Pendiente", "Ожидает", "Oczekuje", "Bekliyor"),
    UNCERTAIN: t("Indeterminado", "Uncertain", "Incierto", "Неизвестно", "Niepewne", "Belirsiz"),
    REVIEW: t("Revisão", "Review", "Revisión", "Проверка", "Weryfikacja", "İnceleme"),
    PAID: t("Pago", "Paid", "Pagado", "Оплачено", "Opłacone", "Ödendi"),
    EXPIRED: t("Expirado", "Expired", "Vencido", "Истекло", "Wygasłe", "Süresi doldu"),
    REFUNDED: t("Estornado", "Refunded", "Reembolsado", "Возвращено", "Zwrócono", "İade edildi"),
    PARTIALLY_REFUNDED: t("Parcialmente estornado", "Partially refunded", "Reembolso parcial", "Частичный возврат", "Częściowy zwrot", "Kısmi iade"),
    DISPUTED: t("Em disputa", "Disputed", "En disputa", "Оспаривается", "Sporne", "İtiraz edildi"),
  } as Record<string, string>)[status] ?? status;
  const reviewLabel = (reason: unknown) => {
    if (typeof reason !== "string") return "—";
    const labels: Record<string, string> = {
      PAID_AFTER_EXPIRY: t("Pago após expiração", "Paid after expiry", "Pago tras vencimiento", "Оплата после срока", "Płatność po terminie", "Süresi geçtikten sonra ödeme"),
      ACTIVE_PREMIUM: t("Premium já ativo", "Premium already active", "Premium ya activo", "Premium уже активен", "Premium już aktywny", "Premium zaten etkin"),
      AMOUNT_MISMATCH: t("Valor divergente", "Amount mismatch", "Importe distinto", "Несовпадение суммы", "Niezgodna kwota", "Tutar uyuşmazlığı"),
      UNMATCHED_PAYMENT: t("Pagamento sem pedido", "Unmatched payment", "Pago sin pedido", "Платёж без заказа", "Płatność bez zamówienia", "Eşleşmeyen ödeme"),
      PAYMENT_MISMATCH: t("Dados divergentes", "Payment mismatch", "Datos distintos", "Несовпадение платежа", "Niezgodne dane płatności", "Ödeme uyuşmazlığı"),
      DUPLICATE_PAYMENT: t("Pagamento duplicado", "Duplicate payment", "Pago duplicado", "Повторный платёж", "Zduplikowana płatność", "Yinelenen ödeme"),
      REFUND_OR_DISPUTE: t("Estorno ou disputa", "Refund or dispute", "Reembolso o disputa", "Возврат или спор", "Zwrot lub spór", "İade veya itiraz"),
      MANUAL_REVIEW: t("Revisão manual", "Manual review", "Revisión manual", "Ручная проверка", "Ręczna weryfikacja", "Manuel inceleme"),
    };
    return labels[reason] ?? reason;
  };
  const orderReviewLabel = (order: AdminSaleOrder) =>
    order.status === "REVIEW" || order.status === "DISPUTED"
      ? order.reviewReason ? reviewLabel(order.reviewReason) : t("Revisão legada · motivo indisponível", "Legacy review · reason unavailable", "Revisión heredada · motivo no disponible", "Старая проверка · причина недоступна", "Starsza weryfikacja · powód niedostępny", "Eski inceleme · neden bilinmiyor")
      : reviewLabel(order.reviewReason);
  const currentEnvironmentLabel = t("Ambiente", "Environment", "Entorno", "Среда", "Środowisko", "Ortam");
  const externallyConfirmedRefund = Boolean(detail && detail.order.hasExternalFullRefundWithoutId === true && detail.order.reviewReason === "REFUND_OR_DISPUTE" && detail.order.status === "REFUNDED");
  const refundAvailable = Boolean(detail && canRequestRefund(detail));
  const canCloseUncertain = Boolean(detail && detail.order.status === "UNCERTAIN" && detail.order.providerCheckoutId == null && detail.order.providerPaymentId == null && detail.order.providerQrCodeId == null && detail.order.paidAt == null && detail.order.reviewState !== "OPEN");

  return <div className="space-y-6 pb-16 lg:pb-0">
    <section className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
      <AdminMetricCard label={t("Recebido bruto", "Gross received", "Importe bruto recibido", "Получено брутто", "Otrzymano brutto", "Alınan brüt tutar")} value={money(totals.grossCents)} detail={t("Somente valores confirmados e contabilizáveis", "Only confirmed, accountable amounts", "Solo importes confirmados y contabilizables", "Только подтверждённые учитываемые суммы", "Tylko potwierdzone, rozliczalne kwoty", "Yalnızca onaylı ve hesaplanabilir tutarlar")} icon={CircleDollarSign} tone="emerald" />
      <AdminMetricCard label={t("Recebido líquido", "Net received", "Importe neto recibido", "Получено нетто", "Otrzymano netto", "Alınan net tutar")} value={money(totals.netCents)} detail={`${t("Estornos concluídos", "Completed refunds", "Reembolsos completados", "Завершённые возвраты", "Zakończone zwroty", "Tamamlanan iadeler")}: ${money(totals.refundedCents)} · ${t("Divergências sem valor", "Unvalued mismatches", "Discrepancias sin valor", "Расхождения без суммы", "Nierozliczone rozbieżności", "Tutarı bilinmeyen uyuşmazlıklar")}: ${Number(totals.unaccountableCount)}`} icon={RotateCcw} tone="violet" />
      <AdminMetricCard label={t("Pagos contabilizáveis", "Accountable receipts", "Pagos contabilizables", "Учитываемые платежи", "Rozliczalne wpłaty", "Hesaplanabilir tahsilatlar")} value={Number(totals.paidCount)} detail={`${t("Recebidos, valor não apurado", "Received, amount unknown", "Recibidos, importe desconocido", "Получено, сумма неизвестна", "Otrzymano, kwota nieznana", "Alındı, tutar bilinmiyor")}: ${Number(totals.unaccountableCount)}`} icon={CheckCircle2} tone="emerald" />
      <AdminMetricCard label={t("Pendentes · revisão · expirados", "Pending · review · expired", "Pendientes · revisión · vencidos", "Ожидают · проверка · истекли", "Oczekujące · weryfikacja · wygasłe", "Bekleyen · inceleme · süresi dolan")} value={`${Number(totals.pendingCount)} · ${Number(totals.reviewCount)} · ${Number(totals.expiredCount)}`} detail={`${t("Estornados", "Refunded", "Reembolsados", "Возвращено", "Zwrócone", "İade edilen")}: ${Number(totals.refundedCount)}`} icon={AlertTriangle} tone="amber" />
    </section>

    <section aria-label={t("Filtros de vendas", "Sales filters", "Filtros de ventas", "Фильтры продаж", "Filtry sprzedaży", "Satış filtreleri")} className="flex flex-wrap gap-2">
      {filters.map((key) => <Link key={key} href={key === "all" ? "/admin/sales" : `/admin/sales?status=${key}`} aria-current={filter === key ? "page" : undefined} className={`rounded-full border px-4 py-2 text-sm font-semibold transition ${filter === key ? "border-amber-300/40 bg-amber-300/10 text-amber-100" : "border-white/10 bg-white/[0.025] text-slate-400 hover:border-white/20 hover:text-white"}`}>{filterLabel(key)}</Link>)}
    </section>

    {orders.length ? <>
      <section className="hidden overflow-hidden rounded-2xl border border-white/8 bg-[#11131a] md:block">
        <div className="border-b border-white/8 px-5 py-4 font-bold text-white">{t("Últimos 100 pedidos", "Latest 100 orders", "Últimos 100 pedidos", "Последние 100 заказов", "Ostatnie 100 zamówień", "Son 100 sipariş")}</div>
        <div className="overflow-x-auto"><table className="w-full min-w-[1120px] text-left text-sm"><thead className="bg-white/[0.025] text-xs uppercase tracking-wide text-slate-500"><tr>
          {[t("Servidor", "Server", "Servidor", "Сервер", "Serwer", "Sunucu"), t("Plano", "Plan", "Plan", "План", "Plan", "Plan"), t("Valor do pedido", "Order amount", "Valor del pedido", "Сумма заказа", "Kwota zamówienia", "Sipariş tutarı"), t("Status", "Status", "Estado", "Статус", "Status", "Durum"), t("Motivo da revisão", "Review reason", "Motivo de revisión", "Причина проверки", "Powód weryfikacji", "İnceleme nedeni"), "providerPaymentId", t("Expiração", "Expiry", "Vencimiento", "Срок", "Wygaśnięcie", "Son kullanma"), currentEnvironmentLabel, ""] .map((heading, index) => <th key={index} className="px-4 py-3 font-semibold">{heading}</th>)}
        </tr></thead><tbody className="divide-y divide-white/6">{orders.map((order) => <tr key={order.id} className="text-slate-300">
          <td className="max-w-[190px] px-4 py-3"><p className="truncate font-semibold text-white">{order.guildName || order.guildId}</p><p className="mt-1 font-mono text-[10px] text-slate-600">{order.guildId}</p></td>
          <td className="px-4 py-3">Premium · {order.durationMonths} {t("mês(es)", "month(s)", "mes(es)", "мес.", "mies.", "ay")}<span className="mt-1 block text-[10px] text-slate-500">{order.paymentMethod === "CREDIT_CARD" ? t("Cartão de crédito", "Credit card", "Tarjeta de crédito", "Банковская карта", "Karta kredytowa", "Kredi kartı") : "Pix"}</span></td>
          <td className="whitespace-nowrap px-4 py-3">{money(order.amountCents)}{order.hasAmountMismatchEvidence && <span className="ml-2 text-[10px] text-amber-200">{hasFinancialReceipt(order) ? t("recebido, valor não apurado", "received, amount unknown", "recibido, importe desconocido", "получено, сумма неизвестна", "otrzymano, kwota nieznana", "alındı, tutar bilinmiyor") : t("confirmação divergente; recebimento não registrado", "mismatched confirmation; receipt not recorded", "confirmación discrepante; recepción no registrada", "подтверждение расходится; получение не записано", "niezgodne potwierdzenie; wpłata nieustalona", "uyuşmayan onay; tahsilat kaydedilmedi")}</span>}</td>
          <td className="px-4 py-3"><StatusBadge status={statusLabel(order.status)} review={order.reviewState === "OPEN" || order.status === "REVIEW" || order.status === "DISPUTED"} success={order.status === "PAID"} /></td>
          <td className="max-w-[170px] px-4 py-3 text-xs text-amber-100/80">{orderReviewLabel(order)}</td>
          <td className="max-w-[140px] px-4 py-3 font-mono text-[10px]">{order.providerPaymentId ?? "—"}{order.paymentMethod === "CREDIT_CARD" && order.invoiceNumber && <span className="mt-1 block font-sans text-[10px] text-slate-500">{t("Fatura", "Invoice", "Factura", "Счёт", "Faktura", "Fatura")}: {order.invoiceNumber}</span>}{order.paymentMethod === "CREDIT_CARD" && order.providerPaymentAdminUrl && <a href={order.providerPaymentAdminUrl} target="_blank" rel="noopener noreferrer" className="mt-1 block font-sans text-[10px] font-semibold text-amber-200 hover:text-amber-100">{t("Abrir no Asaas", "Open in Asaas", "Abrir en Asaas", "Открыть в Asaas", "Otwórz w Asaas", "Asaas'ta aç")}</a>}</td>
          <td className="whitespace-nowrap px-4 py-3 text-xs">{date(order.providerExpiresAt ?? order.expiresAt)}</td>
          <td className="px-4 py-3"><EnvironmentBadge environment={order.environment} /></td>
          <td className="px-4 py-3"><button type="button" onClick={() => void openDetail(order)} aria-label={t("Ver detalhes do pedido", "View order details", "Ver detalles del pedido", "Подробнее о заказе", "Zobacz szczegóły zamówienia", "Sipariş ayrıntılarını gör")} className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-white/10 px-3 py-2 text-xs font-bold text-slate-200 hover:bg-white/5"><Eye className="h-3.5 w-3.5" />{t("Detalhes", "Details", "Detalles", "Детали", "Szczegóły", "Ayrıntılar")}</button></td>
        </tr>)}</tbody></table></div>
      </section>
      <section className="space-y-3 md:hidden" aria-label={t("Pedidos", "Orders", "Pedidos", "Заказы", "Zamówienia", "Siparişler")}>
        {orders.map((order) => <article key={order.id} className="rounded-2xl border border-white/8 bg-[#11131a] p-4">
          <div className="flex items-start justify-between gap-3"><div className="min-w-0"><p className="truncate font-bold text-white">{order.guildName || order.guildId}</p><p className="mt-1 font-mono text-[10px] text-slate-600">{order.guildId}</p></div><StatusBadge status={statusLabel(order.status)} review={order.reviewState === "OPEN" || order.status === "REVIEW" || order.status === "DISPUTED"} success={order.status === "PAID"} /></div>
          <div className="mt-4 grid grid-cols-2 gap-3 text-sm"><Info label={t("Plano", "Plan", "Plan", "План", "Plan", "Plan")} value={`${order.durationMonths} ${t("mês(es)", "month(s)", "mes(es)", "мес.", "mies.", "ay")}`} /><Info label={t("Pagamento", "Payment method", "Método de pago", "Способ оплаты", "Metoda płatności", "Ödeme yöntemi")} value={order.paymentMethod === "CREDIT_CARD" ? t("Cartão de crédito", "Credit card", "Tarjeta de crédito", "Банковская карта", "Karta kredytowa", "Kredi kartı") : "Pix"} /><Info label={t("Valor do pedido", "Order amount", "Valor del pedido", "Сумма заказа", "Kwota zamówienia", "Sipariş tutarı")} value={`${money(order.amountCents)}${order.hasAmountMismatchEvidence ? ` · ${hasFinancialReceipt(order) ? t("recebido; valor não apurado", "received; amount unknown", "recibido; importe desconocido", "получено; сумма неизвестна", "otrzymano; kwota nieznana", "alındı; tutar bilinmiyor") : t("confirmação divergente; recebimento não registrado", "mismatched confirmation; receipt not recorded", "confirmación discrepante; recepción no registrada", "подтверждение расходится; получение не записано", "niezgodne potwierdzenie; wpłata nieustalona", "uyuşmayan onay; tahsilat kaydedilmedi")}` : ""}`} /><Info label={currentEnvironmentLabel} value={order.environment} /><Info label={t("Expiração", "Expiry", "Vencimiento", "Срок", "Wygaśnięcie", "Son kullanma")} value={date(order.providerExpiresAt ?? order.expiresAt)} /></div>
          {(order.reviewReason || order.status === "REVIEW" || order.status === "DISPUTED") && <p className="mt-3 text-xs text-amber-100/80">{t("Revisão", "Review", "Revisión", "Проверка", "Weryfikacja", "İnceleme")}: {orderReviewLabel(order)}</p>}
          <button type="button" onClick={() => void openDetail(order)} className="mt-4 flex w-full cursor-pointer items-center justify-between rounded-xl border border-white/10 px-3 py-2.5 text-sm font-semibold text-slate-200 hover:bg-white/5"><span>{t("Abrir detalhes", "Open details", "Abrir detalles", "Открыть детали", "Otwórz szczegóły", "Ayrıntıları aç")}</span><ChevronRight className="h-4 w-4" /></button>
        </article>)}
      </section>
    </> : <div className="rounded-2xl border border-dashed border-white/12 bg-white/[0.018] p-8 text-center"><p className="text-base font-semibold text-white">{t("Nenhum pedido neste filtro", "No orders match this filter", "No hay pedidos en este filtro", "Нет заказов по фильтру", "Brak zamówień w tym filtrze", "Bu filtrede sipariş yok")}</p><p className="mt-2 text-sm text-slate-400">{t("Altere o filtro para consultar outras vendas.", "Change the filter to view other sales.", "Cambia el filtro para consultar otras ventas.", "Измените фильтр, чтобы посмотреть другие продажи.", "Zmień filtr, aby zobaczyć inne sprzedaże.", "Diğer satışları görmek için filtreyi değiştirin.")}</p></div>}

    <dialog ref={dialog} onClose={closeDetail} aria-labelledby="admin-sale-detail-title" className="m-auto max-h-[92vh] w-[min(96vw,58rem)] overflow-y-auto rounded-3xl border border-amber-300/20 bg-[#11131a] p-0 text-white shadow-[0_24px_90px_rgba(0,0,0,.7)] backdrop:bg-black/75 backdrop:backdrop-blur-sm">
      <div className="sticky top-0 z-10 flex items-start justify-between gap-4 border-b border-white/10 bg-[#11131a]/95 px-5 py-4 backdrop-blur sm:px-7">
        <div className="min-w-0"><p className="text-xs font-bold uppercase tracking-[.18em] text-amber-300">{t("Detalhe de venda", "Sale detail", "Detalle de venta", "Детали продажи", "Szczegóły sprzedaży", "Satış ayrıntısı")}</p><h2 id="admin-sale-detail-title" className="mt-1 truncate text-xl font-bold">{detail?.order.guildName ? String(detail.order.guildName) : selectedOrder?.guildName || selectedOrder?.guildId || "—"}</h2></div>
        <button type="button" onClick={closeDetail} aria-label={t("Fechar detalhes", "Close details", "Cerrar detalles", "Закрыть детали", "Zamknij szczegóły", "Ayrıntıları kapat")} className="cursor-pointer rounded-lg border border-white/10 p-2 text-slate-300 hover:bg-white/5"><X className="h-4 w-4" /></button>
      </div>
      <div className="space-y-6 p-5 sm:p-7">
        {loading && <div role="status" className="flex items-center justify-center gap-3 py-12 text-sm text-slate-400"><span className="h-5 w-5 animate-spin rounded-full border-2 border-white/20 border-t-amber-300" />{t("Carregando detalhes…", "Loading details…", "Cargando detalles…", "Загрузка деталей…", "Ładowanie szczegółów…", "Ayrıntılar yükleniyor…")}</div>}
        {failed && <p role="alert" className="rounded-xl border border-rose-400/20 bg-rose-400/5 p-4 text-sm text-rose-200">{t("Não foi possível carregar os detalhes. Tente novamente.", "Could not load details. Try again.", "No se pudieron cargar los detalles. Inténtalo de nuevo.", "Не удалось загрузить детали. Повторите попытку.", "Nie udało się wczytać szczegółów. Spróbuj ponownie.", "Ayrıntılar yüklenemedi. Tekrar deneyin.")}</p>}
        {detail && <>
          {saleAction === "close_uncertain" && actionMessage && <p role="status" className="rounded-xl border border-emerald-400/20 bg-emerald-400/5 p-4 text-sm text-emerald-200">{actionMessage}</p>}
          <SaleDetailContent detail={detail} money={money} date={date} statusLabel={statusLabel} reviewLabel={reviewLabel} t={t} />
          {detail.refunds.length > 0 && <section className="rounded-2xl border border-white/8 bg-black/10 p-4"><h3 className="font-bold text-white">{t("Solicitações de estorno", "Refund requests", "Solicitudes de reembolso", "Запросы возврата", "Żądania zwrotu", "İade istekleri")}</h3><ul className="mt-3 space-y-2">{detail.refunds.map((refund) => <li key={String(refund.id)} className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-white/8 p-3 text-sm"><span>{money(refund.amountCents)} · {String(refund.status)}</span><span className="text-xs text-slate-500">{date(refund.completedAt ?? refund.processedAt ?? refund.requestedAt)}</span></li>)}</ul></section>}
          {canCloseUncertain && <section className="space-y-4 rounded-2xl border border-amber-300/20 bg-amber-300/[.035] p-4">
            <div><h3 className="font-bold text-amber-100">{t("Pedido sem confirmação do Asaas", "Order not confirmed by Asaas", "Pedido sin confirmar por Asaas", "Заказ не подтверждён Asaas", "Zamówienie niepotwierdzone przez Asaas", "Asaas tarafından doğrulanmamış sipariş")}</h3><p className="mt-1 text-xs text-slate-400">{t("Este pedido não tem ID de checkout nem cobrança vinculada. Você pode encerrá-lo após confirmar que o Asaas não criou a cobrança.", "This order has no linked checkout or payment ID. Close it only after confirming Asaas did not create the charge.", "Este pedido no tiene checkout ni pago vinculados. Ciérralo solo después de confirmar que Asaas no creó el cobro.", "У заказа нет связанного checkout или платежа. Закрывайте его только после подтверждения, что Asaas не создал платёж.", "Zamówienie nie ma powiązanego checkoutu ani płatności. Zamknij je dopiero po potwierdzeniu, że Asaas nie utworzył obciążenia.", "Bu siparişin bağlı checkout veya ödeme kimliği yok. Yalnızca Asaas'ın ödeme oluşturmadığını doğruladıktan sonra kapatın.")}</p></div>
            {!saleAction && <button type="button" onClick={() => beginAction("close_uncertain")} className="rounded-lg bg-amber-300/10 px-3 py-2 text-sm font-semibold text-amber-100 hover:bg-amber-300/15">{t("Encerrar pedido incerto", "Close uncertain order", "Cerrar pedido incierto", "Закрыть неопределённый заказ", "Zamknij niepewne zamówienie", "Belirsiz siparişi kapat")}</button>}
            {saleAction === "close_uncertain" && <form onSubmit={(event) => void submitSaleAction(event)} className="space-y-3 rounded-xl border border-white/8 bg-black/20 p-4">
              <p className="text-sm font-bold text-white">{t("O pedido será marcado como expirado e a guild poderá iniciar outro pagamento.", "The order will be marked expired and the guild can start another payment.", "El pedido se marcará como vencido y el servidor podrá iniciar otro pago.", "Заказ будет отмечен как истёкший, и гильдия сможет начать новую оплату.", "Zamówienie zostanie oznaczone jako wygasłe, a gildia będzie mogła rozpocząć nową płatność.", "Sipariş süresi dolmuş olarak işaretlenecek ve sunucu yeni ödeme başlatabilecek.")}</p>
              <label className="block text-xs text-slate-400">{t("Motivo obrigatório", "Required reason", "Motivo obligatorio", "Обязательная причина", "Wymagany powód", "Zorunlu neden")}<textarea required maxLength={500} value={actionText} onChange={(event) => setActionText(event.target.value)} rows={3} className="mt-1 block w-full rounded-lg border border-white/10 bg-black/30 px-3 py-2 text-sm text-white" /></label>
              <label className="flex items-start gap-2 text-xs text-slate-300"><input type="checkbox" checked={confirmAction} onChange={(event) => setConfirmAction(event.target.checked)} className="mt-0.5 accent-amber-300" />{t("Confirmo que verifiquei no Asaas que esta tentativa não criou um checkout ou cobrança.", "I confirm I checked Asaas and this attempt did not create a checkout or payment.", "Confirmo que verifiqué en Asaas que este intento no creó un checkout ni un pago.", "Подтверждаю, что проверил Asaas и эта попытка не создала checkout или платёж.", "Potwierdzam, że sprawdziłem w Asaas i ta próba nie utworzyła checkoutu ani płatności.", "Asaas'ı kontrol ettiğimi ve bu denemenin checkout veya ödeme oluşturmadığını onaylıyorum.")}</label>
              {actionMessage && <p role="status" className="text-sm text-amber-100">{actionMessage}</p>}
              <div className="flex flex-wrap gap-2"><button type="submit" disabled={!confirmAction || !actionText.trim() || actionBusy} className="rounded-lg bg-amber-300 px-4 py-2 text-sm font-bold text-black disabled:cursor-not-allowed disabled:opacity-40">{actionBusy ? t("Processando…", "Processing…", "Procesando…", "Обработка…", "Przetwarzanie…", "İşleniyor…") : t("Confirmar encerramento", "Confirm closure", "Confirmar cierre", "Подтвердить закрытие", "Potwierdź zamknięcie", "Kapatmayı onayla")}</button><button type="button" disabled={actionBusy} onClick={() => { setSaleAction(null); setConfirmAction(false); setActionText(""); setActionMessage(null); }} className="rounded-lg border border-white/10 px-4 py-2 text-sm text-slate-300">{t("Cancelar", "Cancel", "Cancelar", "Отмена", "Anuluj", "İptal")}</button></div>
            </form>}
          </section>}
          {detail.order.reviewState === "OPEN" && <section className="space-y-4 rounded-2xl border border-amber-300/20 bg-amber-300/[.035] p-4">
            <div><h3 className="font-bold text-amber-100">{t("Ações de revisão", "Review actions", "Acciones de revisión", "Действия проверки", "Działania weryfikacyjne", "İnceleme işlemleri")}</h3><p className="mt-1 text-xs text-slate-400">{t("Cada ação exige confirmação e será registrada na auditoria.", "Each action requires confirmation and is recorded in the audit log.", "Cada acción requiere confirmación y quedará registrada en auditoría.", "Каждое действие требует подтверждения и попадёт в журнал аудита.", "Każde działanie wymaga potwierdzenia i zostanie zapisane w audycie.", "Her işlem onay gerektirir ve denetim kaydına yazılır.")}</p></div>
            {externallyConfirmedRefund && <div className="rounded-xl border border-violet-300/20 bg-violet-300/[.05] p-4 text-sm text-violet-100" role="status">
              <p>{String(detail.order.status) === "REFUNDED"
                ? t("Estorno externo total confirmado pelo Asaas. O pedido segue em revisão para conferência; este evento não revoga o Premium.", "The full external refund was confirmed by Asaas. The order remains under review; this event does not revoke Premium.", "Asaas confirmó el reembolso externo total. El pedido sigue en revisión; este evento no revoca Premium.", "Asaas подтвердил полный внешний возврат. Заказ остаётся на проверке; это событие не отзывает Premium.", "Asaas potwierdził pełny zwrot zewnętrzny. Zamówienie pozostaje w weryfikacji; to zdarzenie nie odbiera Premium.", "Asaas tam harici iadeyi doğruladı. Sipariş incelemede kalır; bu olay Premium'u iptal etmez.")
                : t("Estorno externo parcial confirmado pelo Asaas. O pedido segue em revisão para conferência; este evento não revoga o Premium.", "The partial external refund was confirmed by Asaas. The order remains under review; this event does not revoke Premium.", "Asaas confirmó el reembolso externo parcial. El pedido sigue en revisión; este evento no revoca Premium.", "Asaas подтвердил частичный внешний возврат. Заказ остаётся на проверке; это событие не отзывает Premium.", "Asaas potwierdził częściowy zwrot zewnętrzny. Zamówienie pozostaje w weryfikacji; to zdarzenie nie odbiera Premium.", "Asaas kısmi harici iadeyi doğruladı. Sipariş incelemede kalır; bu olay Premium'u iptal etmez.")}</p>
              <Link href={`/${language}/admin/subscriptions`} className="mt-2 inline-flex font-semibold underline underline-offset-4">{t("Gerenciar acesso em Assinaturas", "Manage access in Subscriptions", "Gestionar el acceso en Suscripciones", "Управлять доступом в разделе «Подписки»", "Zarządzaj dostępem w Subskrypcjach", "Abonelikler bölümünde erişimi yönetin")}</Link>
            </div>}
            {!saleAction && <div className="flex flex-wrap gap-2">{!externallyConfirmedRefund && <><button type="button" onClick={() => beginAction("approve")} className="rounded-lg bg-emerald-300/10 px-3 py-2 text-sm font-semibold text-emerald-100 hover:bg-emerald-300/15">{t("Aprovar plano", "Approve plan", "Aprobar plan", "Одобрить план", "Zatwierdź plan", "Planı onayla")}</button>{refundAvailable && <button type="button" onClick={() => beginAction("refund")} className="rounded-lg bg-rose-300/10 px-3 py-2 text-sm font-semibold text-rose-100 hover:bg-rose-300/15">{t("Solicitar estorno", "Request refund", "Solicitar reembolso", "Запросить возврат", "Zleć zwrot", "İade iste")}</button>}</>}<button type="button" onClick={() => beginAction("resolve")} className="rounded-lg bg-white/5 px-3 py-2 text-sm font-semibold text-slate-200 hover:bg-white/10">{t("Marcar como resolvido", "Mark resolved", "Marcar como resuelto", "Отметить решённым", "Oznacz jako rozwiązane", "Çözüldü olarak işaretle")}</button></div>}
            {saleAction && (!externallyConfirmedRefund || saleAction === "resolve") && <form onSubmit={(event) => void submitSaleAction(event)} className="space-y-3 rounded-xl border border-white/8 bg-black/20 p-4">
              <h4 className="text-sm font-bold text-white">{saleAction === "approve" ? t("Confirmar aprovação do plano", "Confirm plan approval", "Confirmar aprobación del plan", "Подтвердить одобрение плана", "Potwierdź zatwierdzenie planu", "Plan onayını doğrula") : saleAction === "resolve" ? t("Resolver revisão", "Resolve review", "Resolver revisión", "Закрыть проверку", "Rozwiąż weryfikację", "İncelemeyi çöz") : t("Solicitar devolução de dinheiro", "Request return of funds", "Solicitar devolución de dinero", "Запросить возврат средств", "Zleć zwrot środków", "Para iadesi iste")}</h4>
              {saleAction === "refund" && <div className="rounded-lg border border-rose-300/20 bg-rose-300/[.06] p-3 text-xs text-rose-100">{t("Isto envia uma solicitação real ao Asaas. O dinheiro não será considerado devolvido até o webhook confirmar DONE. Não repita se o resultado ficar inconclusivo.", "This sends a real request to Asaas. Money is not counted as refunded until a webhook confirms DONE. Do not repeat an inconclusive result.", "Esto envía una solicitud real a Asaas. No se contará como reembolso hasta que el webhook confirme DONE. No repitas si el resultado es incierto.", "Это отправит реальный запрос в Asaas. Возврат не учитывается до подтверждения DONE вебхуком. Не повторяйте запрос при неопределённом результате.", "To wysyła rzeczywiste żądanie do Asaas. Zwrot nie będzie liczony, dopóki webhook nie potwierdzi DONE. Nie ponawiaj przy niepewnym wyniku.", "Bu, Asaas'a gerçek bir istek gönderir. Webhook DONE onaylayana kadar iade sayılmaz. Sonuç belirsizse tekrarlamayın.")}</div>}
              {saleAction === "refund" && <label className="block text-xs text-slate-400">{t("Valor em centavos inteiros", "Amount in whole cents", "Importe en centavos enteros", "Сумма в целых центах", "Kwota w całych groszach", "Tam kuruş olarak tutar")}<input type="number" min={1} max={availableRefundCents(detail)} step={1} required value={actionAmountCents} onChange={(event) => setActionAmountCents(Number(event.target.value))} className="mt-1 block w-full rounded-lg border border-white/10 bg-black/30 px-3 py-2 text-sm text-white" /><span className="mt-1 block">{money(actionAmountCents)} · {t("máximo disponível após operações concluídas ou em processamento", "maximum remaining after completed or processing operations", "máximo disponible tras operaciones completadas o en curso", "остаток с учётом завершённых и выполняемых операций", "maksimum po uwzględnieniu zakończonych i trwających operacji", "tamamlanan veya süren işlemler sonrası kullanılabilir üst sınır")}</span></label>}
              <label className="block text-xs text-slate-400">{saleAction === "resolve" ? t("Nota obrigatória", "Required resolution note", "Nota obligatoria", "Обязательная заметка", "Wymagana notatka", "Zorunlu çözüm notu") : t("Motivo obrigatório", "Required reason", "Motivo obligatorio", "Обязательная причина", "Wymagany powód", "Zorunlu neden")}<textarea required maxLength={saleAction === "resolve" ? 1000 : 500} value={actionText} onChange={(event) => setActionText(event.target.value)} rows={3} className="mt-1 block w-full rounded-lg border border-white/10 bg-black/30 px-3 py-2 text-sm text-white" /></label>
              <label className="flex items-start gap-2 text-xs text-slate-300"><input type="checkbox" checked={confirmAction} onChange={(event) => setConfirmAction(event.target.checked)} className="mt-0.5 accent-amber-300" />{saleAction === "refund" ? t("Confirmo que esta ação enviará uma solicitação de estorno real no valor informado.", "I confirm this sends a real refund request for the amount entered.", "Confirmo que esta acción enviará una solicitud real por el importe indicado.", "Подтверждаю отправку реального запроса на возврат указанной суммы.", "Potwierdzam wysłanie rzeczywistego żądania zwrotu podanej kwoty.", "Belirtilen tutar için gerçek bir iade isteği gönderileceğini onaylıyorum.") : saleAction === "approve" ? t("Confirmo que devo conceder o plano Premium para este pagamento revisado.", "I confirm Premium should be granted for this reviewed payment.", "Confirmo que se debe conceder Premium por este pago revisado.", "Подтверждаю выдачу Premium по этому проверенному платежу.", "Potwierdzam przyznanie Premium za tę zweryfikowaną płatność.", "Bu incelenen ödeme için Premium verileceğini onaylıyorum.") : t("Confirmo que a revisão será fechada sem alterar os valores ou status financeiros.", "I confirm the review will close without changing financial values or status.", "Confirmo que la revisión se cerrará sin cambiar importes ni estado financiero.", "Подтверждаю закрытие проверки без изменения суммы или финансового статуса.", "Potwierdzam zamknięcie weryfikacji bez zmiany kwot ani statusu finansowego.", "Finansal tutar veya durum değişmeden incelemenin kapanacağını onaylıyorum.")}</label>
              {actionMessage && <p role="status" className="text-sm text-amber-100">{actionMessage}</p>}
              <div className="flex flex-wrap gap-2"><button type="submit" disabled={!confirmAction || !actionText.trim() || actionBusy || (saleAction === "refund" && (!Number.isSafeInteger(actionAmountCents) || actionAmountCents <= 0))} className="rounded-lg bg-amber-300 px-4 py-2 text-sm font-bold text-black disabled:cursor-not-allowed disabled:opacity-40">{actionBusy ? t("Processando…", "Processing…", "Procesando…", "Обработка…", "Przetwarzanie…", "İşleniyor…") : saleAction === "refund" ? t("Enviar solicitação", "Send request", "Enviar solicitud", "Отправить запрос", "Wyślij żądanie", "İsteği gönder") : t("Confirmar ação", "Confirm action", "Confirmar acción", "Подтвердить действие", "Potwierdź działanie", "İşlemi onayla")}</button><button type="button" disabled={actionBusy} onClick={() => { setSaleAction(null); setConfirmAction(false); setActionText(""); setActionMessage(null); }} className="rounded-lg border border-white/10 px-4 py-2 text-sm text-slate-300">{t("Cancelar", "Cancel", "Cancelar", "Отмена", "Anuluj", "İptal")}</button></div>
            </form>}
          </section>}
        </>}
      </div>
    </dialog>
  </div>;
}

function StatusBadge({ status, review, success }: { status: string; review: boolean; success: boolean }) {
  return <span className={`inline-flex whitespace-nowrap rounded-full border px-2.5 py-1 text-[11px] font-bold ${review ? "border-amber-300/25 bg-amber-300/8 text-amber-100" : success ? "border-emerald-300/25 bg-emerald-300/8 text-emerald-100" : "border-white/10 bg-white/[.03] text-slate-300"}`}>{status}</span>;
}

function EnvironmentBadge({ environment }: { environment: string }) {
  const production = environment === "production";
  return <span className={`rounded-full border px-2 py-1 text-[10px] font-bold ${production ? "border-emerald-300/20 bg-emerald-300/5 text-emerald-100" : "border-violet-300/20 bg-violet-300/5 text-violet-100"}`}>{production ? "PROD" : "SANDBOX"}</span>;
}

function Info({ label, value }: { label: string; value: string }) {
  return <div className="min-w-0 rounded-xl border border-white/8 bg-black/15 p-3"><p className="text-[11px] text-slate-500">{label}</p><p className="mt-1 break-words text-sm font-semibold text-slate-100">{value}</p></div>;
}

function SaleDetailContent({ detail, money, date, statusLabel, reviewLabel, t }: {
  detail: SaleDetail;
  money: (cents: unknown) => string;
  date: (value: unknown) => string;
  statusLabel: (status: string) => string;
  reviewLabel: (reason: unknown) => string;
  t: (pt: string, en: string, es: string, ru: string, pl: string, tr: string) => string;
}) {
  const order = detail.order;
  const timeline = detail.timeline;
  const displayValue = (value: unknown) => value === null || value === undefined || value === "" ? "—" : String(value);
  const hasValue = (value: unknown) => value !== null && value !== undefined && value !== "";
  const sourceLabel = (source: unknown) => ({
    timeline: t("Linha do tempo", "Timeline", "Cronología", "Хронология", "Oś czasu", "Zaman çizelgesi"),
    webhook: "Webhook",
    audit: t("Auditoria", "Audit", "Auditoría", "Аудит", "Audyt", "Denetim"),
  } as Record<string, string>)[String(source)] ?? "—";
  const timelineKindLabel = (entry: Record<string, unknown>) => entry.source === "audit" && entry.kind === "ASAAS_WEBHOOK_REPLAY"
    ? t("Reenvio de webhook Asaas ignorado", "Asaas webhook replay ignored", "Reenvío de webhook de Asaas ignorado", "Повтор webhook Asaas проигнорирован", "Ponowienie webhooka Asaas zignorowane", "Asaas webhook tekrarı yok sayıldı")
    : displayValue(entry.kind);
  const timelineReasonLabel = (entry: Record<string, unknown>) => entry.source === "audit" && entry.reason === "REPLAY_IGNORED"
    ? t("Entrega repetida válida; sem nova alteração financeira", "Valid repeated delivery; no new financial change", "Entrega repetida válida; sin nuevos cambios financieros", "Повторная допустимая доставка; финансовых изменений нет", "Prawidłowe ponowne dostarczenie; bez nowych zmian finansowych", "Geçerli yinelenen teslimat; yeni finansal değişiklik yok")
    : String(entry.reason).slice(0, 500);
  const originalCents = order.amountCents;
  const legacyReview = order.status === "REVIEW" || order.status === "DISPUTED";
  const reviewText = legacyReview && !hasValue(order.reviewState)
    ? t("Revisão legada pendente · motivo indisponível", "Legacy review pending · reason unavailable", "Revisión heredada pendiente · motivo no disponible", "Старая проверка ожидает · причина недоступна", "Starsza weryfikacja oczekuje · powód niedostępny", "Eski inceleme bekliyor · neden bilinmiyor")
    : hasValue(order.reviewState) ? `${displayValue(order.reviewState)} · ${reviewLabel(order.reviewReason)}`
      : t("Sem revisão aberta", "No open review", "Sin revisión abierta", "Нет открытой проверки", "Brak otwartej weryfikacji", "Açık inceleme yok");
  const hasMismatchEvidence = Boolean(order.hasAmountMismatchEvidence);
  const unknownReceivedAmount = hasMismatchEvidence && hasFinancialReceipt(order);
  return <>
    <section className="grid gap-3 sm:grid-cols-3">
      <Info label={t("Valor do pedido", "Order amount", "Valor del pedido", "Сумма заказа", "Kwota zamówienia", "Sipariş tutarı")} value={money(originalCents)} />
      <Info label={t("Devolvido (concluído)", "Refunded (completed)", "Reembolsado (completado)", "Возвращено (завершено)", "Zwrócono (zakończone)", "İade (tamamlandı)")} value={unknownReceivedAmount ? "—" : money(order.refundedCents)} />
      <Info label={t("Recebido líquido", "Net received", "Importe neto recibido", "Получено нетто", "Otrzymano netto", "Alınan net tutar")} value={unknownReceivedAmount ? t("Indisponível: valor divergente", "Unavailable: amount mismatch", "No disponible: importe distinto", "Недоступно: сумма расходится", "Niedostępne: rozbieżność kwoty", "Kullanılamıyor: tutar uyuşmazlığı") : hasMismatchEvidence ? t("Sem recebimento registrado", "No receipt recorded", "Sin recepción registrada", "Получение не зарегистрировано", "Brak zarejestrowanej wpłaty", "Tahsilat kaydedilmedi") : money(order.netCents)} />
    </section>
    <section className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
      <Info label={t("Servidor", "Server", "Servidor", "Сервер", "Serwer", "Sunucu")} value={`${displayValue(order.guildName)} · ${displayValue(order.guildId)}`} />
      <Info label={t("Plano / duração", "Plan / duration", "Plan / duración", "План / срок", "Plan / czas trwania", "Plan / süre")} value={`Premium · ${displayValue(order.durationMonths)} ${t("mês(es)", "month(s)", "mes(es)", "мес.", "mies.", "ay")}`} />
      <Info label={t("Financeiro", "Financial status", "Estado financiero", "Финансовый статус", "Status finansowy", "Finansal durum")} value={statusLabel(String(order.status ?? ""))} />
      <Info label={t("Pagamento", "Payment method", "Método de pago", "Способ оплаты", "Metoda płatności", "Ödeme yöntemi")} value={order.paymentMethod === "CREDIT_CARD" ? t("Cartão de crédito", "Credit card", "Tarjeta de crédito", "Банковская карта", "Karta kredytowa", "Kredi kartı") : "Pix"} />
      <Info label={t("Revisão", "Review", "Revisión", "Проверка", "Weryfikacja", "İnceleme")} value={reviewText} />
      <Info label={t("Ambiente", "Environment", "Entorno", "Среда", "Środowisko", "Ortam")} value={displayValue(order.environment)} />
      <Info label={t("ID interno / referência externa", "Internal order ID / external reference", "ID interno / referencia externa", "Внутренний ID / внешняя ссылка", "Wewnętrzne ID / referencja zewnętrzna", "Dahili sipariş kimliği / dış referans")} value={String(order.id ?? "—")} />
      <Info label="Asaas · providerPaymentId" value={displayValue(order.providerPaymentId)} />
      {order.paymentMethod === "CREDIT_CARD" && hasValue(order.invoiceNumber) && <Info label={t("Número da fatura Asaas", "Asaas invoice number", "Número de factura de Asaas", "Номер счёта Asaas", "Numer faktury Asaas", "Asaas fatura numarası")} value={displayValue(order.invoiceNumber)} />}
      <Info label="Asaas · providerQrCodeId" value={displayValue(order.providerQrCodeId)} />
      <Info label="Asaas · providerCheckoutId" value={displayValue(order.providerCheckoutId)} />
      {hasValue(order.subscriptionId) && <Info label={t("Assinatura Asaas", "Asaas subscription", "Suscripción de Asaas", "Подписка Asaas", "Subskrypcja Asaas", "Asaas aboneliği")} value={`${displayValue(order.providerSubscriptionId)} · ${displayValue(order.subscriptionStatus)}${order.cancelAtPeriodEnd === true ? ` · ${t("renovação cancelada", "renewal canceled", "renovación cancelada", "продление отменено", "odnowienie anulowane", "yenileme iptal edildi")}` : ""}`} />}
      {hasValue(order.subscriptionId) && <Info label={t("Período pago até", "Paid through", "Período pagado hasta", "Оплачено до", "Opłacono do", "Ödenen dönem sonu")} value={date(order.subscriptionPeriodEnd)} />}
      <Info label={t("Criado", "Created", "Creado", "Создан", "Utworzono", "Oluşturuldu")} value={date(order.createdAt)} />
      <Info label={t("Recebido", "Received", "Recibido", "Получено", "Otrzymano", "Alındı")} value={date(order.paidAt)} />
      <Info label={t("Confirmado pelo provedor", "Provider confirmed", "Confirmado por el proveedor", "Подтверждено провайдером", "Potwierdzone przez operatora", "Sağlayıcı tarafından onaylandı")} value={date(order.providerConfirmedAt)} />
      {order.paymentMethod === "CREDIT_CARD" && typeof order.providerPaymentAdminUrl === "string" && <a href={order.providerPaymentAdminUrl} target="_blank" rel="noopener noreferrer" className="inline-flex w-fit items-center rounded-lg border border-amber-300/20 px-3 py-2 text-sm font-semibold text-amber-200 hover:bg-amber-300/5">{t("Abrir cobrança no Asaas", "Open payment in Asaas", "Abrir cobro en Asaas", "Открыть платёж в Asaas", "Otwórz płatność w Asaas", "Ödemeyi Asaas'ta aç")}</a>}
      <Info label={t("Expiração local", "Local expiry", "Vencimiento local", "Локальный срок", "Lokalny termin", "Yerel son kullanma")} value={date(order.expiresAt)} />
      <Info label={t("Expiração informada pelo Asaas", "Asaas provider expiry", "Vencimiento informado por Asaas", "Срок от Asaas", "Termin podany przez Asaas", "Asaas tarafından bildirilen son kullanma")} value={date(order.providerExpiresAt)} />
      <Info label={t("Revisado em", "Reviewed at", "Revisado el", "Проверено", "Sprawdzono", "İncelenme tarihi")} value={date(order.reviewedAt)} />
    </section>
    {typeof order.reviewNotes === "string" && order.reviewNotes && <section className="rounded-xl border border-amber-300/15 bg-amber-300/[.035] p-4"><h3 className="text-xs font-bold uppercase tracking-wide text-amber-100">{t("Notas da revisão", "Review notes", "Notas de revisión", "Заметки проверки", "Notatki weryfikacji", "İnceleme notları")}</h3><p className="mt-2 break-words text-sm text-slate-300">{order.reviewNotes.slice(0, 1000)}</p></section>}
    <section className="overflow-hidden rounded-2xl border border-white/8 bg-black/10">
      <div className="flex items-center gap-2 border-b border-white/8 px-4 py-3 font-bold text-white"><CalendarClock className="h-4 w-4 text-amber-300" />{t("Linha do tempo", "Timeline", "Cronología", "Хронология", "Oś czasu", "Zaman çizelgesi")}<span className="ml-auto text-xs font-normal text-slate-500">{timeline.length}</span></div>
      {timeline.length ? <ol className="divide-y divide-white/6">{timeline.map((entry, index) => <li key={String(entry.key ?? index)} className="grid gap-2 px-4 py-4 sm:grid-cols-[150px_minmax(0,1fr)]">
        <time className="text-xs text-slate-500">{date(entry.occurredAt)}</time>
        <div className="min-w-0"><div className="flex flex-wrap items-center gap-2"><span className="text-sm font-semibold text-slate-100">{timelineKindLabel(entry)}</span><span className="rounded-full border border-white/10 px-2 py-0.5 text-[10px] text-slate-400">{sourceLabel(entry.source)}</span>{hasValue(entry.webhookStatus) && <span className="text-[10px] text-slate-500">{String(entry.webhookStatus)}</span>}</div>
          {(hasValue(entry.fromStatus) || hasValue(entry.toStatus)) && <p className="mt-1 text-xs text-slate-400">{displayValue(entry.fromStatus)} → {displayValue(entry.toStatus)}</p>}
          {hasValue(entry.reason) && <p className="mt-1 break-words text-xs text-slate-400">{timelineReasonLabel(entry)}</p>}
          <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 font-mono text-[10px] text-slate-600">{hasValue(entry.actorDiscordUserId) && <span>actor: {String(entry.actorDiscordUserId)}</span>}{hasValue(entry.webhookEventId) && <span>webhook #{String(entry.webhookEventId)}</span>}{hasValue(entry.refundId) && <span>refund #{String(entry.refundId)}</span>}{hasValue(entry.externalEventId) && <span>event: {String(entry.externalEventId)}</span>}{hasValue(entry.providerPaymentId) && <span>payment: {String(entry.providerPaymentId)}</span>}{hasValue(entry.providerQrCodeId) && <span>qr: {String(entry.providerQrCodeId)}</span>}</div>
        </div>
      </li>)}</ol> : <p className="p-5 text-sm text-slate-500">{t("Nenhum evento correlacionado encontrado.", "No correlated events found.", "No se encontraron eventos correlacionados.", "Связанные события не найдены.", "Nie znaleziono powiązanych zdarzeń.", "İlişkili olay bulunamadı.")}</p>}
    </section>
  </>;
}

function hasFinancialReceipt(order: { paidAt?: unknown; status?: unknown }): boolean {
  return Boolean(order.paidAt) || ["PAID", "REFUNDED", "PARTIALLY_REFUNDED", "DISPUTED"].includes(String(order.status));
}

function availableRefundCents(detail: SaleDetail): number {
  try {
    const total = BigInt(String(detail.order.amountCents ?? 0));
    const reserved = detail.refunds.reduce((sum, refund) =>
      ["DONE", "REQUESTED", "PROCESSING"].includes(String(refund.status)) ? sum + BigInt(String(refund.amountCents ?? 0)) : sum, BigInt(0));
    const remaining = total - reserved;
    return remaining > BigInt(0) && remaining <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(remaining) : 0;
  } catch { return 0; }
}

function canRequestRefund(detail: SaleDetail): boolean {
  return detail.order.reviewState === "OPEN" && Boolean(detail.order.paidAt) && Boolean(detail.order.providerPaymentId) &&
    ["PAID", "PARTIALLY_REFUNDED"].includes(String(detail.order.status)) && detail.order.hasAmountMismatchEvidence !== true &&
    availableRefundCents(detail) > 0;
}
