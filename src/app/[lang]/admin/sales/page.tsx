import { AdminSalesView } from "@/components/admin/admin-sales-view";
import { dashboardText } from "@/components/dashboard/messages";
import { isLocale } from "@/config/i18n.config";
import { requireBotOwner } from "@/lib/admin-auth";
import { AdminSaleFilter, getAdminSales } from "@/lib/admin-backoffice";

export const dynamic = "force-dynamic";

const allowedFilters: AdminSaleFilter[] = ["all", "paid", "pending", "review", "refunded", "expired"];

export default async function AdminSalesPage({
  params,
  searchParams,
}: {
  params: Promise<{ lang: string }>;
  searchParams: Promise<{ status?: string }>;
}) {
  await requireBotOwner();
  const [{ lang }, query] = await Promise.all([params, searchParams]);
  const language = isLocale(lang) ? lang : "en-US";
  const filter = allowedFilters.includes(query.status as AdminSaleFilter) ? query.status as AdminSaleFilter : "all";
  const { totals, orders } = await getAdminSales(filter);
  const t = (pt: string, en: string, es: string, ru: string, pl: string, tr: string) => dashboardText(language, pt, en, es, ru, pl, tr);

  return <div className="space-y-6 pb-16 lg:pb-0">
    <header>
      <p className="text-xs font-bold uppercase tracking-[0.2em] text-amber-300">{t("Comercial", "Commercial", "Comercial", "Продажи", "Sprzedaż", "Ticaret")}</p>
      <h1 className="mt-2 text-3xl font-bold text-white">{t("Vendas", "Sales", "Ventas", "Продажи", "Sprzedaż", "Satışlar")}</h1>
      <p className="mt-2 text-sm text-slate-400">{t("Pedidos e métricas do ambiente Asaas configurado. O líquido desconta apenas estornos concluídos; divergências de valor não entram nos totais.", "Orders and metrics for the configured Asaas environment. Net subtracts completed refunds only; amount mismatches are excluded.", "Pedidos y métricas del entorno Asaas configurado. El neto descuenta solo reembolsos completados; los importes discrepantes se excluyen.", "Заказы и показатели настроенной среды Asaas. Нетто учитывает завершённые возвраты; платежи с расхождением суммы исключены.", "Zamówienia i dane skonfigurowanego środowiska Asaas. Netto odejmuje tylko zakończone zwroty; rozbieżności kwot są wykluczone.", "Yapılandırılmış Asaas ortamının siparişleri ve ölçümleri. Net tutar yalnızca tamamlanan iadeleri düşer; tutar uyuşmazlıkları hariçtir.")}</p>
    </header>
    <AdminSalesView language={language} filter={filter} totals={totals} orders={orders} />
  </div>;
}
