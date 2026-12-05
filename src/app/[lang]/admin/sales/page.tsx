import { AdminSalesView } from "@/components/admin/admin-sales-view";
import { AdminStripeSalesView } from "@/components/admin/admin-stripe-sales-view";
import { dashboardText } from "@/components/dashboard/messages";
import { isLocale } from "@/config/i18n.config";
import { requireBotOwner } from "@/lib/admin-auth";
import { AdminSaleFilter, getAdminSales } from "@/lib/admin-backoffice";
import { getAdminStripeSales } from "@/lib/admin-stripe-sales";
import Link from "next/link";

export const dynamic = "force-dynamic";

const allowedFilters: AdminSaleFilter[] = ["all", "paid", "pending", "review", "refunded", "expired"];

export default async function AdminSalesPage({
  params,
  searchParams,
}: {
  params: Promise<{ lang: string }>;
  searchParams: Promise<{ status?: string; provider?: string; page?: string; q?: string }>;
}) {
  await requireBotOwner();
  const [{ lang }, query] = await Promise.all([params, searchParams]);
  const language = isLocale(lang) ? lang : "en-US";
  const filter = allowedFilters.includes(query.status as AdminSaleFilter) ? query.status as AdminSaleFilter : "all";
  const provider = query.provider === "stripe" ? "stripe" : "asaas";
  const salesData = provider === "asaas" ? await getAdminSales(filter) : null;
  const stripePage = Number.parseInt(query.page ?? "1", 10);
  const stripeData = provider === "stripe" ? await getAdminStripeSales({ page: Number.isFinite(stripePage) ? stripePage : 1, search: query.q }) : null;
  const t = (pt: string, en: string, es: string, ru: string, pl: string, tr: string) => dashboardText(language, pt, en, es, ru, pl, tr);

  return <div className="space-y-6 pb-16 lg:pb-0">
    <header>
      <p className="text-xs font-bold uppercase tracking-[0.2em] text-amber-300">{t("Comercial", "Commercial", "Comercial", "Продажи", "Sprzedaż", "Ticaret")}</p>
      <h1 className="mt-2 text-3xl font-bold text-white">{t("Vendas", "Sales", "Ventas", "Продажи", "Sprzedaż", "Satışlar")}</h1>
      <p className="mt-2 text-sm text-slate-400">{provider === "asaas"
        ? t("Pedidos e métricas do ambiente Asaas configurado. O líquido desconta apenas estornos concluídos; divergências de valor não entram nos totais.", "Orders and metrics for the configured Asaas environment. Net subtracts completed refunds only; amount mismatches are excluded.", "Pedidos y métricas del entorno Asaas configurado. El neto descuenta solo reembolsos completados; los importes discrepantes se excluyen.", "Заказы и показатели настроенной среды Asaas. Нетто учитывает завершённые возвраты; платежи с расхождением суммы исключены.", "Zamówienia i dane skonfigurowanego środowiska Asaas. Netto odejmuje tylko zakończone zwroty; rozbieżności kwot są wykluczone.", "Yapılandırılmış Asaas ortamının siparişleri ve ölçümleri. Net tutar yalnızca tamamlanan iadeleri düşer; tutar uyuşmazlıkları hariçtir.")
        : t("Visão somente leitura do ledger Stripe, separada por ambiente e moeda.", "Read-only Stripe ledger view, separated by environment and currency.", "Vista de solo lectura del registro Stripe, separada por entorno y moneda.", "Просмотр реестра Stripe только для чтения с разделением по среде и валюте.", "Widok rejestru Stripe tylko do odczytu, z podziałem na środowisko i walutę.", "Ortam ve para birimine ayrılmış salt okunur Stripe kayıt görünümü.")}</p>
    </header>
    <nav className="flex flex-wrap gap-2" aria-label={t("Provedor de pagamento", "Payment provider", "Proveedor de pago", "Платёжный провайдер", "Operator płatności", "Ödeme sağlayıcısı")}>
      <Link href="/admin/sales" aria-current={provider === "asaas" ? "page" : undefined} className={`rounded-full border px-4 py-2 text-sm font-semibold ${provider === "asaas" ? "border-amber-300/40 bg-amber-300/10 text-amber-100" : "border-white/10 text-slate-400"}`}>Asaas</Link>
      <Link href="/admin/sales?provider=stripe" aria-current={provider === "stripe" ? "page" : undefined} className={`rounded-full border px-4 py-2 text-sm font-semibold ${provider === "stripe" ? "border-violet-300/40 bg-violet-300/10 text-violet-100" : "border-white/10 text-slate-400"}`}>Stripe</Link>
    </nav>
    {salesData && <AdminSalesView language={language} filter={filter} totals={salesData.totals} orders={salesData.orders} />}
    {stripeData && <AdminStripeSalesView language={language} data={stripeData.orders} totals={stripeData.totals} page={stripeData.page} totalPages={stripeData.totalPages} totalCount={stripeData.totalCount} search={stripeData.search} />}
  </div>;
}
