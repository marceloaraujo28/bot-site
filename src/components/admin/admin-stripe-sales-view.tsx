import type { Locale } from "@/config/i18n.config";
import type { AdminStripeSale, AdminStripeTotals } from "@/lib/admin-stripe-sales";
import { AdminStripeReviewAction } from "@/components/admin/admin-stripe-review-action";
import { dashboardText } from "@/components/dashboard/messages";
import { AlertTriangle, CheckCircle2, Clock3 } from "lucide-react";
import Link from "next/link";

export function AdminStripeSalesView({ language, data, totals, page, totalPages, totalCount, search }: {
  language: Locale;
  data: AdminStripeSale[];
  totals: AdminStripeTotals[];
  page: number;
  totalPages: number;
  totalCount: number;
  search: string;
}) {
  const t = (pt: string, en: string, es: string, ru: string, pl: string, tr: string) => dashboardText(language, pt, en, es, ru, pl, tr);
  const date = (value: unknown) => {
    if (!value) return "—";
    const parsed = new Date(String(value));
    return Number.isNaN(parsed.getTime()) ? "—" : new Intl.DateTimeFormat(language, { dateStyle: "medium", timeStyle: "short", timeZone: "UTC" }).format(parsed);
  };
  const money = (cents: string | number, currency: string) => {
    const value = Number(cents) / 100;
    if (!Number.isFinite(value)) return "—";
    try { return new Intl.NumberFormat(language, { style: "currency", currency }).format(value); }
    catch { return `${value.toFixed(2)} ${currency}`; }
  };
  const dashboardLink = (order: AdminStripeSale) => order.environment === "sandbox" && order.providerPaymentId && /^pi_[A-Za-z0-9]+$/.test(order.providerPaymentId)
    ? `https://dashboard.stripe.com/test/payments/${encodeURIComponent(order.providerPaymentId)}` : null;
  const label = (value: string | null | undefined) => value?.replaceAll("_", " ") || "—";
  const disputeLabel = (value: AdminStripeSale["disputeStatus"]) => {
    if (value === "IN_PROGRESS") return t("Contestação em andamento", "Dispute in progress", "Disputa en curso", "Спор рассматривается", "Spór w toku", "İtiraz sürüyor");
    if (value === "WON") return t("Contestação ganha", "Dispute won", "Disputa ganada", "Спор выигран", "Spór wygrany", "İtiraz kazanıldı");
    if (value === "LOST") return t("Contestação perdida", "Dispute lost", "Disputa perdida", "Спор проигран", "Spór przegrany", "İtiraz kaybedildi");
    return null;
  };

  return <section className="space-y-6">
    <div className="rounded-xl border border-violet-300/15 bg-violet-300/[.035] p-4 text-sm text-violet-100/90">
      {t("Registro local de vendas Stripe. Os totais são separados por ambiente e moeda; nenhuma conversão cambial é aplicada.", "Local Stripe sales records. Totals are separated by environment and currency; no currency conversion is applied.", "Registro local de ventas de Stripe. Los totales se separan por entorno y moneda, sin conversión de divisas.", "Локальный реестр продаж Stripe. Итоги разделены по среде и валюте без конвертации.", "Lokalny rejestr sprzedaży Stripe. Sumy są rozdzielone według środowiska i waluty, bez przeliczania kursów.", "Yerel Stripe satış kayıtları. Toplamlar ortam ve para birimine göre ayrılır; kur dönüşümü uygulanmaz.")}
      <p className="mt-2">{t("O líquido subtrai apenas estornos concluídos e registrados localmente na mesma moeda. Alguns pedidos podem ficar fora dos totais durante a conferência; disputas e taxas não são descontadas. Revisões abertas podem ser resolvidas nos detalhes do pedido.", "Net subtracts only completed refunds recorded locally in the same currency. Some orders may be excluded from totals while being reviewed; disputes and fees are not deducted. Open reviews can be resolved in the order details.", "El neto solo descuenta reembolsos completados y registrados localmente en la misma moneda. Algunos pedidos pueden quedar fuera de los totales durante la revisión; no se descuentan disputas ni comisiones. Las revisiones abiertas se pueden resolver en los detalles del pedido.", "Из нетто вычитаются только завершённые возвраты, записанные локально в той же валюте. Некоторые заказы могут быть исключены из итогов на время проверки; споры и комиссии не вычитаются. Открытые проверки можно закрыть в деталях заказа.", "Netto odejmuje tylko zakończone zwroty zapisane lokalnie w tej samej walucie. Niektóre zamówienia mogą być pominięte w sumach podczas weryfikacji; spory i opłaty nie są odliczane. Otwarte weryfikacje można zamknąć w szczegółach zamówienia.", "Net tutardan yalnızca aynı para biriminde yerel olarak kaydedilen tamamlanmış iadeler düşülür. Bazı siparişler inceleme sırasında toplamlara dahil edilmeyebilir; itirazlar ve ücretler düşülmez. Açık incelemeler sipariş ayrıntılarından çözülebilir.")}</p>
    </div>

    <div className="space-y-3">
      <h2 className="text-lg font-bold text-white">{t("Totais por ambiente e moeda", "Totals by environment and currency", "Totales por entorno y moneda", "Итоги по среде и валюте", "Sumy według środowiska i waluty", "Ortam ve para birimine göre toplamlar")}</h2>
      {totals.length ? <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">{totals.map((row) => <article key={`${row.environment}:${row.currency}`} className="rounded-2xl border border-white/10 bg-white/[.025] p-4">
        <div className="flex items-center justify-between gap-3"><span className="rounded-full border border-violet-300/20 px-2.5 py-1 text-xs font-bold uppercase text-violet-100">{row.environment} · {row.currency}</span><span className="text-xs text-slate-500">{row.paidCount} {t("pagos", "paid", "pagados", "оплачено", "opłacono", "ödendi")}</span></div>
        <dl className="mt-4 grid grid-cols-3 gap-2 text-xs"><div><dt className="text-slate-500">{t("Bruto", "Gross", "Bruto", "Брутто", "Brutto", "Brüt")}</dt><dd className="mt-1 font-bold text-white">{money(row.grossCents, row.currency)}</dd></div><div><dt className="text-slate-500">{t("Estornado", "Refunded", "Reembolsado", "Возврат", "Zwroty", "İade")}</dt><dd className="mt-1 font-bold text-white">{money(row.refundedCents, row.currency)}</dd></div><div><dt className="text-slate-500">{t("Líquido", "Net", "Neto", "Нетто", "Netto", "Net")}</dt><dd className="mt-1 font-bold text-white">{money(row.netCents, row.currency)}</dd></div></dl>
        <p className="mt-3 text-xs text-slate-500">{row.pendingCount} {t("pendentes", "pending", "pendientes", "ожидают", "oczekujące", "bekliyor")} · {row.reviewCount} {t("em revisão", "under review", "en revisión", "на проверке", "do weryfikacji", "incelemede")}</p>
      </article>)}</div> : <p className="rounded-xl border border-white/10 p-5 text-sm text-slate-400">{t("Nenhum pedido Stripe encontrado.", "No Stripe orders found.", "No se encontraron pedidos de Stripe.", "Заказы Stripe не найдены.", "Nie znaleziono zamówień Stripe.", "Stripe siparişi bulunamadı.")}</p>}
    </div>

    <div className="space-y-3">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div><h2 className="text-lg font-bold text-white">{t("Pedidos Stripe", "Stripe orders", "Pedidos de Stripe", "Заказы Stripe", "Zamówienia Stripe", "Stripe siparişleri")}</h2><p className="mt-1 text-xs text-slate-500">{totalCount} {t("pedidos", "orders", "pedidos", "заказов", "zamówień", "sipariş")}</p></div>
        <form action="/admin/sales" method="get" className="flex flex-wrap gap-2">
          <input type="hidden" name="provider" value="stripe" />
          <input name="q" defaultValue={search} maxLength={100} placeholder={t("Buscar guild, ID ou status", "Search guild, ID or status", "Buscar guild, ID o estado", "Поиск гильдии, ID или статуса", "Szukaj gildii, ID lub statusu", "Lonca, kimlik veya durum ara")} className="min-w-56 rounded-lg border border-white/10 bg-black/20 px-3 py-2 text-sm text-white placeholder:text-slate-500" />
          <button className="rounded-lg border border-violet-300/25 px-3 py-2 text-sm font-semibold text-violet-100">{t("Filtrar", "Filter", "Filtrar", "Фильтр", "Filtruj", "Filtrele")}</button>
        </form>
      </div>
      <div className="overflow-x-auto rounded-xl border border-white/10">
      <table className="w-full min-w-[760px] text-left text-sm">
        <thead className="bg-white/[.03] text-xs uppercase tracking-wide text-slate-500"><tr>
          <th className="px-4 py-3">{t("Guild", "Guild", "Guild", "Гильдия", "Gildia", "Lonca")}</th><th className="px-4 py-3">{t("Criado", "Created", "Creado", "Создан", "Utworzono", "Oluşturuldu")}</th><th className="px-4 py-3">{t("Valor", "Amount", "Importe", "Сумма", "Kwota", "Tutar")}</th><th className="px-4 py-3">{t("Status", "Status", "Estado", "Статус", "Status", "Durum")}</th><th className="px-4 py-3">{t("Detalhes", "Details", "Detalles", "Детали", "Szczegóły", "Detaylar")}</th>
        </tr></thead>
        <tbody className="divide-y divide-white/6">
      {data.map((order) => {
        const hasReview = order.reviewState === "OPEN" || ["REVIEW", "DISPUTED"].includes(order.status);
        const outbound = dashboardLink(order);
        const refundedCents = Number(order.refundedCents);
        const amountCents = Number(order.amountCents);
        const hasCompletedRefund = Number.isFinite(refundedCents) && refundedCents > 0;
        const fullyRefunded = hasCompletedRefund && Number.isFinite(amountCents) && amountCents > 0 && refundedCents >= amountCents;
        const refundLabel = fullyRefunded
          ? t("Estorno total concluído", "Fully refunded", "Reembolso total completado", "Полный возврат завершён", "Pełny zwrot zakończony", "Tam iade tamamlandı")
          : t("Estorno parcial concluído", "Partially refunded", "Reembolso parcial completado", "Частичный возврат завершён", "Częściowy zwrot zakończony", "Kısmi iade tamamlandı");
        const currentDisputeLabel = disputeLabel(order.disputeStatus);
        const disputeTone = order.disputeStatus === "WON" ? "text-emerald-200" : order.disputeStatus === "LOST" ? "text-rose-200" : "text-amber-200";
        return <tr key={order.id} className="align-top hover:bg-white/[.02]">
          <td className="px-4 py-3"><p className="font-semibold text-white">{order.guildName || t("Guild sem nome", "Unnamed guild", "Guild sin nombre", "Гильдия без имени", "Gildia bez nazwy", "Adsız lonca")}</p><p className="mt-1 font-mono text-[11px] text-slate-500">{order.guildId}</p></td>
          <td className="whitespace-nowrap px-4 py-3 text-xs text-slate-400">{date(order.createdAt)}</td>
          <td className="whitespace-nowrap px-4 py-3"><p className="font-bold text-white">{money(order.amountCents, order.currency)}</p><p className="mt-1 text-[10px] uppercase text-slate-500">{order.environment}</p></td>
          <td className="px-4 py-3"><span className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-bold uppercase ${hasReview ? "border-amber-300/25 text-amber-100" : order.status === "PAID" ? "border-emerald-300/25 text-emerald-100" : "border-white/10 text-slate-300"}`}>{hasReview ? <AlertTriangle className="h-3.5 w-3.5" /> : order.status === "PAID" ? <CheckCircle2 className="h-3.5 w-3.5" /> : <Clock3 className="h-3.5 w-3.5" />}{fullyRefunded ? refundLabel : label(order.status)}</span>{currentDisputeLabel && <p className={`mt-1 text-[10px] font-semibold ${disputeTone}`}>{currentDisputeLabel}</p>}{hasCompletedRefund && !fullyRefunded && <p className="mt-1 text-[10px] text-slate-300">{refundLabel}</p>}{hasReview && <p className="mt-1 text-[10px] text-amber-200">{label(order.reviewReason || order.reviewState)}</p>}</td>
          <td className="px-4 py-3"><details className="group min-w-24"><summary className="cursor-pointer list-none text-xs font-semibold text-violet-200 underline decoration-violet-300/30 underline-offset-4 [&::-webkit-details-marker]:hidden">{t("Ver pedido", "View order", "Ver pedido", "Открыть заказ", "Zobacz zamówienie", "Siparişi gör")}</summary>
          <div className="space-y-4 border-t border-white/8 px-4 py-4">
            <dl className="grid gap-3 text-sm sm:grid-cols-2 xl:grid-cols-3">
              <Info label={t("ID do pedido", "Order ID", "ID del pedido", "ID заказа", "ID zamówienia", "Sipariş kimliği")} value={order.id} />
              <Info label={t("Ambiente / moeda", "Environment / currency", "Entorno / moneda", "Среда / валюта", "Środowisko / waluta", "Ortam / para birimi")} value={`${order.environment} · ${order.currency}`} />
              <Info label={t("Valor do pedido", "Order amount", "Importe del pedido", "Сумма заказа", "Kwota zamówienia", "Sipariş tutarı")} value={money(order.amountCents, order.currency)} />
              <Info label={t("Estorno concluído", "Completed refunds", "Reembolsos completados", "Завершённые возвраты", "Zakończone zwroty", "Tamamlanan iadeler")} value={money(order.refundedCents, order.currency)} />
              {hasCompletedRefund && <Info label={t("Situação do estorno", "Refund status", "Estado del reembolso", "Статус возврата", "Status zwrotu", "İade durumu")} value={refundLabel} />}
              <Info label={t("Líquido local", "Local net", "Neto local", "Локальное нетто", "Netto lokalne", "Yerel net")} value={order.netCents === null ? "—" : money(order.netCents, order.currency)} />
              <Info label={t("Pagamento / checkout", "Payment / checkout", "Pago / checkout", "Платёж / checkout", "Płatność / checkout", "Ödeme / checkout")} value={`${order.providerPaymentId || "—"} · ${order.providerCheckoutId || "—"}`} />
              <Info label={t("Fatura / assinatura", "Invoice / subscription", "Factura / suscripción", "Счёт / подписка", "Faktura / subskrypcja", "Fatura / abonelik")} value={`${order.providerInvoiceId || "—"} · ${order.providerSubscriptionId || "—"}`} />
              <Info label={t("Status da assinatura", "Subscription status", "Estado de suscripción", "Статус подписки", "Status subskrypcji", "Abonelik durumu")} value={`${label(order.subscriptionStatus)}${order.cancelAtPeriodEnd ? ` · ${t("cancelamento ao fim do período", "cancels at period end", "se cancela al final del período", "отмена в конце периода", "anulowanie pod koniec okresu", "dönem sonunda iptal")}` : ""}`} />
              <Info label={t("Data de pagamento", "Paid at", "Fecha de pago", "Дата оплаты", "Data płatności", "Ödeme tarihi")} value={date(order.paidAt)} />
              <Info label={t("Revisão", "Review", "Revisión", "Проверка", "Weryfikacja", "İnceleme")} value={`${label(order.reviewState)} · ${label(order.reviewReason)}`} />
              {currentDisputeLabel && <Info label={t("Status da contestação", "Dispute status", "Estado de la disputa", "Статус спора", "Status sporu", "İtiraz durumu")} value={currentDisputeLabel} />}
            </dl>
            {order.reviewNotes && <p className="rounded-lg border border-amber-300/10 bg-amber-300/[.03] p-3 text-sm text-amber-100/80">{order.reviewNotes.slice(0, 1000)}</p>}
            {order.reviewState === "OPEN" && <AdminStripeReviewAction orderId={order.id} language={language} />}
            {outbound && <a href={outbound} target="_blank" rel="noopener noreferrer" className="inline-flex rounded-lg border border-violet-300/20 px-3 py-2 text-xs font-semibold text-violet-100 hover:bg-violet-300/5">{t("Abrir pagamento no Stripe (test)", "Open payment in Stripe (test)", "Abrir pago en Stripe (test)", "Открыть платёж в Stripe (тест)", "Otwórz płatność w Stripe (test)", "Stripe'ta ödemeyi aç (test)")}</a>}
            <div className="rounded-xl border border-white/8">
              <h3 className="border-b border-white/8 px-4 py-3 text-sm font-bold text-white">{t("Linha do tempo", "Timeline", "Cronología", "Хронология", "Oś czasu", "Zaman çizelgesi")}</h3>
              {order.timeline.length ? <ol className="divide-y divide-white/6">{order.timeline.map((event, index) => <li key={String(event.key ?? index)} className="grid gap-1 px-4 py-3 sm:grid-cols-[150px_minmax(0,1fr)]">
                <time className="text-xs text-slate-500">{date(event.occurredAt)}</time>
                <div><p className="text-sm font-semibold text-slate-200">{label(String(event.kind || "event"))}{event.providerEventType ? ` · ${String(event.providerEventType)}` : ""}</p>
                  {Boolean(event.fromStatus || event.toStatus) && <p className="mt-1 text-xs text-slate-400">{label(String(event.fromStatus || "—"))} → {label(String(event.toStatus || "—"))}</p>}
                  {Boolean(event.reason) && <p className="mt-1 break-words text-xs text-slate-400">{String(event.reason).slice(0, 300)}</p>}
                  <p className="mt-1 text-[10px] text-slate-600">{String(event.source || "")} · {label(String(event.webhookStatus || ""))}{event.externalEventId ? ` · ${String(event.externalEventId)}` : ""}</p>
                </div>
              </li>)}</ol> : <p className="p-4 text-sm text-slate-500">{t("Nenhum evento correlacionado encontrado.", "No correlated events found.", "No se encontraron eventos relacionados.", "Связанные события не найдены.", "Nie znaleziono powiązanych zdarzeń.", "İlişkili olay bulunamadı.")}</p>}
            </div>
          </div>
          </details></td>
        </tr>;
      })}
        {!data.length && <tr><td colSpan={5} className="px-4 py-8 text-center text-sm text-slate-400">{t("Nenhum pedido encontrado.", "No orders found.", "No se encontraron pedidos.", "Заказы не найдены.", "Nie znaleziono zamówień.", "Sipariş bulunamadı.")}</td></tr>}
        </tbody>
      </table>
      </div>
      <nav aria-label={t("Paginação de pedidos", "Order pagination", "Paginación de pedidos", "Страницы заказов", "Stronicowanie zamówień", "Sipariş sayfaları")} className="flex items-center justify-between gap-3 text-sm">
        <span className="text-xs text-slate-500">{t("Página", "Page", "Página", "Страница", "Strona", "Sayfa")} {page} {t("de", "of", "de", "из", "z", "/")} {totalPages}</span>
        <div className="flex gap-2">
          {page > 1 ? <Link href={`/admin/sales?provider=stripe&page=${page - 1}&q=${encodeURIComponent(search)}`} className="rounded-lg border border-white/10 px-3 py-2 text-slate-200">{t("Anterior", "Previous", "Anterior", "Назад", "Poprzednia", "Önceki")}</Link> : <span className="rounded-lg border border-white/5 px-3 py-2 text-slate-600">{t("Anterior", "Previous", "Anterior", "Назад", "Poprzednia", "Önceki")}</span>}
          {page < totalPages ? <Link href={`/admin/sales?provider=stripe&page=${page + 1}&q=${encodeURIComponent(search)}`} className="rounded-lg border border-violet-300/25 px-3 py-2 text-violet-100">{t("Próxima", "Next", "Siguiente", "Далее", "Następna", "Sonraki")}</Link> : <span className="rounded-lg border border-white/5 px-3 py-2 text-slate-600">{t("Próxima", "Next", "Siguiente", "Далее", "Następna", "Sonraki")}</span>}
        </div>
      </nav>
    </div>
  </section>;
}

function Info({ label, value }: { label: string; value: string }) {
  return <div className="min-w-0"><dt className="text-xs text-slate-500">{label}</dt><dd className="mt-1 break-words font-medium text-slate-200">{value}</dd></div>;
}
