import { AdminEmptyState, AdminMetricCard } from "@/components/admin/admin-cards";
import { dashboardText } from "@/components/dashboard/messages";
import { isLocale } from "@/config/i18n.config";
import { requireBotOwner } from "@/lib/admin-auth";
import { getAdminSales } from "@/lib/admin-backoffice";
import { AlertTriangle, CircleDollarSign, Clock3, Receipt } from "lucide-react";

export const dynamic = "force-dynamic";

export default async function AdminSalesPage({ params }: { params: Promise<{ lang: string }> }) {
  await requireBotOwner();
  const { lang } = await params;
  const t = (pt: string, en: string, es: string, ru: string, pl: string, tr: string) => dashboardText(lang, pt, en, es, ru, pl, tr);
  const { totals, orders, environment } = await getAdminSales();
  const money = (cents: number) => new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" }).format(cents / 100);
  const date = (value: Date | null) => value ? new Intl.DateTimeFormat(isLocale(lang) ? lang : "en-US", { dateStyle: "short", timeStyle: "short" }).format(value) : "—";
  const headings = [t("Servidor", "Server", "Servidor", "Сервер", "Serwer", "Sunucu"), t("Plano", "Plan", "Plan", "План", "Plan", "Plan"), t("Valor", "Amount", "Importe", "Сумма", "Kwota", "Tutar"), t("Status", "Status", "Estado", "Статус", "Status", "Durum"), t("Criado", "Created", "Creado", "Создан", "Utworzono", "Oluşturuldu"), t("Pago", "Paid", "Pagado", "Оплачено", "Opłacono", "Ödendi")];
  return <div className="space-y-6 pb-16 lg:pb-0">
    <header><p className="text-xs font-bold uppercase tracking-[0.2em] text-amber-300">{t("Comercial", "Commercial", "Comercial", "Продажи", "Sprzedaż", "Ticaret")}</p><h1 className="mt-2 text-3xl font-bold text-white">{t("Vendas", "Sales", "Ventas", "Продажи", "Sprzedaż", "Satışlar")}</h1><p className="mt-2 text-sm text-slate-400">{t("Pagamentos PIX registrados", "Recorded PIX payments", "Pagos PIX registrados", "Зарегистрированные платежи PIX", "Zarejestrowane płatności PIX", "Kaydedilen PIX ödemeleri")} · {environment === "sandbox" ? "Sandbox" : t("Produção", "Production", "Producción", "Рабочая среда", "Produkcja", "Üretim")}</p></header>
    <section className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
      <AdminMetricCard label={t("Recebido bruto", "Gross received", "Importe bruto recibido", "Получено всего", "Otrzymano brutto", "Alınan brüt tutar")} value={money(Number(totals.grossCents))} detail={t("Antes de taxas e estornos", "Before fees and refunds", "Antes de comisiones y reembolsos", "До вычета комиссий и возвратов", "Przed opłatami i zwrotami", "Ücretler ve iadeler öncesi")} icon={CircleDollarSign} tone="emerald" />
      <AdminMetricCard label={t("Pagamentos recebidos", "Payments received", "Pagos recibidos", "Полученные платежи", "Otrzymane płatności", "Alınan ödemeler")} value={Number(totals.paidCount)} icon={Receipt} tone="violet" />
      <AdminMetricCard label={t("Pedidos pendentes", "Pending orders", "Pedidos pendientes", "Ожидающие заказы", "Oczekujące zamówienia", "Bekleyen siparişler")} value={Number(totals.pendingCount)} icon={Clock3} tone="amber" />
      <AdminMetricCard label={t("Em revisão ou disputa", "Review or dispute", "En revisión o disputa", "На проверке или оспорено", "W weryfikacji lub sporze", "İncelemede veya itirazda")} value={Number(totals.reviewCount)} detail={`${t("Estornos", "Refunds", "Reembolsos", "Возвраты", "Zwroty", "İadeler")}: ${totals.refundedCount}`} icon={AlertTriangle} tone="amber" />
    </section>
    {orders.length ? <section className="overflow-hidden rounded-2xl border border-white/8 bg-[#11131a]"><div className="border-b border-white/8 px-5 py-4 font-bold text-white">{t("Últimos 100 pedidos", "Latest 100 orders", "Últimos 100 pedidos", "Последние 100 заказов", "Ostatnie 100 zamówień", "Son 100 sipariş")}</div><div className="overflow-x-auto"><table className="w-full min-w-[700px] text-left text-sm"><thead className="text-slate-500"><tr>{headings.map((name, index) => <th className="px-4 py-3" key={index}>{name}</th>)}</tr></thead><tbody className="divide-y divide-white/6">{orders.map((order) => <tr key={order.id} className="text-slate-300"><td className="px-4 py-3">{order.guildName || order.guildId}</td><td className="px-4 py-3">Premium · {order.durationMonths} {t("mês(es)", "month(s)", "mes(es)", "мес.", "mies.", "ay")}</td><td className="px-4 py-3">{money(order.amountCents)}</td><td className="px-4 py-3">{order.status}</td><td className="px-4 py-3">{date(order.createdAt)}</td><td className="px-4 py-3">{date(order.paidAt)}</td></tr>)}</tbody></table></div></section> : <AdminEmptyState title={t("Nenhum pedido registrado", "No orders recorded", "No hay pedidos registrados", "Заказов нет", "Brak zamówień", "Kayıtlı sipariş yok")} description={t("Os pedidos PIX deste ambiente aparecerão aqui.", "PIX orders from this environment will appear here.", "Los pedidos PIX de este entorno aparecerán aquí.", "Здесь появятся заказы PIX из этой среды.", "Tutaj pojawią się zamówienia PIX z tego środowiska.", "Bu ortamdaki PIX siparişleri burada görünür.")} />}
  </div>;
}
