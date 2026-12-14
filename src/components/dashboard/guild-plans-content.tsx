"use client";

import { useDashboardGuild } from "@/components/dashboard/dashboard-guild-context";
import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { cardPaymentMessages, planVerificationMessage, plansMessages, premiumActiveMessage, stripePlanMessages, stripeStatusFailureMessage } from "./plans-messages";
import { notifyDashboardAuthFailure } from "./dashboard-auth-expiry";

type Order = { id: string; status: string; paymentMethod: "PIX" | "CREDIT_CARD"; checkoutUrl: string | null; months: number; amountCents: number; expiresAt: string; qrPayload: string | null; qrImage: string | null };
type StripeSubscription = { canCancel: boolean; cancelAtPeriodEnd: boolean; cancellationConfirmed: boolean; currentPeriodEnd: string | null };

export function GuildPlansContent() {
  const { language, guild, billing } = useDashboardGuild();
  const text = plansMessages(language);
  const cardText = cardPaymentMessages(language);
  const stripeText = stripePlanMessages(language);
  const verificationLabel = planVerificationMessage(language);
  const router = useRouter();
  const dialog = useRef<HTMLDialogElement>(null);
  const pollingOrder = useRef(false);
  const [order, setOrder] = useState<Order | null>(null);
  const [busy, setBusy] = useState(false);
  const [selectedMethod, setSelectedMethod] = useState<"PIX" | "CREDIT_CARD">("PIX");
  const [selectedPlanMonths, setSelectedPlanMonths] = useState<number | null>(null);
  const [restoring, setRestoring] = useState(true);
  const [verificationFailed, setVerificationFailed] = useState(false);
  const [modalOpen, setModalOpen] = useState(false);
  const [error, setError] = useState("");
  const [seconds, setSeconds] = useState(0);
  const [copied, setCopied] = useState(false);
  const [cancelingRenewal, setCancelingRenewal] = useState(false);
  const [renewalCanceled, setRenewalCanceled] = useState(false);
  const [renewalMessage, setRenewalMessage] = useState("");
  const [stripeSubscription, setStripeSubscription] = useState<StripeSubscription | null>(null);
  const [stripeSubscriptionLoading, setStripeSubscriptionLoading] = useState(false);
  const [stripeSubscriptionFailed, setStripeSubscriptionFailed] = useState(false);
  const [stripeCanceling, setStripeCanceling] = useState(false);
  const [stripeRenewalMessage, setStripeRenewalMessage] = useState("");
  const endpoint = `/api/dashboard/guilds/${encodeURIComponent(guild.id)}/payments`;
  const isBrazilian = language === "pt-BR";

  async function copyPixCode() {
    if (!order?.qrPayload) return;
    try {
      await navigator.clipboard.writeText(order.qrPayload);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2200);
    } catch {
      setCopied(false);
    }
  }

  useEffect(() => {
    if (!isBrazilian) {
      setOrder(null);
      setRestoring(false);
      return;
    }
    let active = true;
    setOrder(null);
    setRestoring(true);
    fetch(endpoint, { cache: "no-store" })
      .then(async (response) => {
        if (await notifyDashboardAuthFailure(response)) throw new Error("authentication_required");
        if (!response.ok) throw new Error("unavailable");
        return response.json() as Promise<Order | null>;
      })
      .then((order) => {
        if (!active) return;
        setVerificationFailed(false);
        if (order) {
          setOrder(order);
          setSeconds(Math.max(0, Math.ceil((new Date(order.expiresAt).getTime() - Date.now()) / 1000)));
        }
      })
      .catch(() => { if (active) { setVerificationFailed(true); setError(text[0]); } })
      .finally(() => { if (active) setRestoring(false); });
    return () => { active = false; };
  }, [endpoint, isBrazilian, text]);

  useEffect(() => {
    let active = true;
    setStripeSubscription(null);
    setStripeSubscriptionLoading(true);
    setStripeSubscriptionFailed(false);
    fetch(`/api/stripe/subscription?guildId=${encodeURIComponent(guild.id)}`, { cache: "no-store" })
      .then(async (response) => {
        if (await notifyDashboardAuthFailure(response)) throw new Error("authentication_required");
        if (!response.ok) throw new Error("unavailable");
        return response.json() as Promise<StripeSubscription>;
      })
      .then((result) => { if (active) setStripeSubscription(result); })
      .catch(() => { if (active) setStripeSubscriptionFailed(true); })
      .finally(() => { if (active) setStripeSubscriptionLoading(false); });
    return () => { active = false; };
  }, [guild.id]);

  useEffect(() => {
    const element = dialog.current;
    if (!element) return;
    if (modalOpen && !element.open) element.showModal();
    if (!modalOpen && element.open) element.close();
  }, [modalOpen]);

  useEffect(() => {
    if (!isBrazilian) return;
    if (!order || !["CREATING", "PENDING", "UNCERTAIN", "REVIEW"].includes(order.status)) return;
    let activeEffect = true;
    const controller = new AbortController();
    const timer = window.setInterval(() => setSeconds(Math.max(0, Math.ceil((new Date(order.expiresAt).getTime() - Date.now()) / 1000))), 1000);
    const poll = window.setInterval(async () => {
      if (pollingOrder.current || document.hidden) return;
      pollingOrder.current = true;
      try {
        const response = await fetch(endpoint, { cache: "no-store", signal: controller.signal });
        if (!activeEffect || await notifyDashboardAuthFailure(response) || !response.ok) return;
        const active = await response.json() as Order | null;
        if (!activeEffect) return;
        if (active) { setOrder(active); return; }
        const finalResponse = await fetch(`${endpoint}?id=${encodeURIComponent(order.id)}`, { cache: "no-store", signal: controller.signal });
        if (!activeEffect || await notifyDashboardAuthFailure(finalResponse) || !finalResponse.ok) return;
        const updated = await finalResponse.json() as Order;
        if (!activeEffect) return;
        setOrder(updated);
        if (updated.status === "PAID") router.refresh();
      } catch { /* Retry on the next tick. */ }
      finally { pollingOrder.current = false; }
    }, 10000);
    return () => { activeEffect = false; controller.abort(); window.clearInterval(timer); window.clearInterval(poll); };
  }, [endpoint, isBrazilian, order, router]);

  async function buy(months: number, paymentMethod: "PIX" | "CREDIT_CARD" = "PIX") {
    setBusy(true); setSelectedMethod(paymentMethod); setSelectedPlanMonths(months); setError(""); setOrder(null); setModalOpen(true);
    try {
      const response = await fetch(endpoint, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ months, paymentMethod }) });
      if (await notifyDashboardAuthFailure(response)) throw new Error("authentication_required");
      if (response.status === 409) { const result = await response.json(); throw new Error(result.error === "active_premium" ? "active_premium" : "order_in_progress"); }
      if (!response.ok) throw new Error("unavailable");
      const result = await response.json() as Order;
      setOrder(result); setSeconds(Math.max(0, Math.ceil((new Date(result.expiresAt).getTime() - Date.now()) / 1000)));
      if (result.paymentMethod === "CREDIT_CARD" && result.checkoutUrl) window.location.assign(result.checkoutUrl);
    } catch (cause) {
      if (cause instanceof Error && cause.message === "authentication_required") return;
      setError(cause instanceof Error && cause.message === "active_premium" ? text[1] : cause instanceof Error && cause.message === "order_in_progress" ? text[2] : paymentMethod === "CREDIT_CARD" ? cardText.failure : text[3]);
      // A failed request may still have created an order at the provider.
      setVerificationFailed(true);
      try {
        const activeResponse = await fetch(endpoint, { cache: "no-store" });
        if (await notifyDashboardAuthFailure(activeResponse)) return;
        if (activeResponse.ok) {
          const active = await activeResponse.json() as Order | null;
          setOrder(active);
          if (active) setSeconds(Math.max(0, Math.ceil((new Date(active.expiresAt).getTime() - Date.now()) / 1000)));
          setVerificationFailed(false);
        }
      } catch { /* Keep purchasing disabled until the page is refreshed. */ }
    } finally { setBusy(false); }
  }

  async function startStripeCheckout(months: number) {
    setBusy(true);
    setSelectedPlanMonths(months);
    setError("");
    let redirecting = false;
    try {
      const response = await fetch("/api/stripe/checkout", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ periodMonths: months, locale: language, guildId: guild.id }),
      });
      if (await notifyDashboardAuthFailure(response)) throw new Error("authentication_required");
      const result = await response.json() as { url?: string };
      if (!response.ok || !result.url) throw new Error("checkout_failed");
      window.location.assign(result.url);
      redirecting = true;
    } catch {
      setError(stripeText.checkoutFailure);
    } finally {
      if (!redirecting) setBusy(false);
    }
  }

  async function cancelRenewal() {
    if (!billing.recurringSubscription || billing.recurringSubscription.cancelAtPeriodEnd || cancelingRenewal) return;
    if (!window.confirm(cardText.cancelConfirm)) return;
    setCancelingRenewal(true);
    setRenewalMessage("");
    try {
      const response = await fetch(`/api/dashboard/guilds/${encodeURIComponent(guild.id)}/subscriptions`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ confirm: true }),
      });
      if (await notifyDashboardAuthFailure(response)) throw new Error("authentication_required");
      if (!response.ok) throw new Error("cancel_failed");
      const result = await response.json() as { currentPeriodEnd: string | null };
      const endDate = result.currentPeriodEnd ? new Intl.DateTimeFormat(language, { dateStyle: "medium", timeStyle: "short", timeZone: "UTC" }).format(new Date(result.currentPeriodEnd)) : "—";
      setRenewalCanceled(true);
      setRenewalMessage(cardText.cancelSuccess.replace("{date}", endDate));
      router.refresh();
    } catch {
      setRenewalMessage(cardText.cancelFailure);
    } finally { setCancelingRenewal(false); }
  }

  async function cancelStripeRenewal() {
    if (!stripeSubscription?.canCancel || stripeSubscription.cancelAtPeriodEnd || stripeCanceling) return;
    if (!window.confirm(stripeText.cancelConfirm)) return;
    setStripeCanceling(true);
    setStripeRenewalMessage("");
    try {
      const response = await fetch("/api/stripe/cancel", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ guildId: guild.id }),
      });
      if (await notifyDashboardAuthFailure(response)) throw new Error("authentication_required");
      if (!response.ok) throw new Error("cancel_failed");
      const result = await response.json() as { cancelAtPeriodEnd: boolean; cancellationConfirmed: boolean; currentPeriodEnd: string | null };
      setStripeSubscription({ canCancel: false, cancelAtPeriodEnd: result.cancelAtPeriodEnd, cancellationConfirmed: result.cancellationConfirmed, currentPeriodEnd: result.currentPeriodEnd });
      setStripeRenewalMessage("");
      router.refresh();
    } catch {
      setStripeRenewalMessage(stripeText.cancelFailure);
    } finally {
      setStripeCanceling(false);
    }
  }

  const plans = [
    { months: 1, duration: text[4], price: "R$ 17,00", amountUsd: 5, cadence: isBrazilian ? "mês" : stripeText.cadence[0], badge: isBrazilian ? text[7] : stripeText.save[0] },
    { months: 6, duration: text[5], price: "R$ 90,00", amountUsd: 23, cadence: isBrazilian ? "6 meses" : stripeText.cadence[1], badge: isBrazilian ? text[8] : stripeText.save[1] },
    { months: 12, duration: text[6], price: "R$ 170,00", amountUsd: 45, cadence: isBrazilian ? "ano" : stripeText.cadence[2], badge: isBrazilian ? text[9] : stripeText.save[2] },
  ];
  const pending = !!order && ["CREATING", "PENDING", "UNCERTAIN", "REVIEW"].includes(order.status);
  const activePremium = billing.plan !== "FREE" || billing.features.includes("EVENTS") || billing.features.includes("KILLBOARD");
  const stripePeriodEnd = stripeSubscription?.currentPeriodEnd ? new Date(stripeSubscription.currentPeriodEnd).getTime() : Number.NaN;
  const stripePremiumUntilActive = activePremium && Number.isFinite(stripePeriodEnd) && stripePeriodEnd > Date.now();
  const showStripeRenewalStatus = Boolean(stripeRenewalMessage || stripeSubscription?.canCancel || (stripeSubscription?.cancellationConfirmed && stripePremiumUntilActive));
  const time = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;

  return <>
    <p className="text-xs font-bold uppercase tracking-[0.18em] text-violet-300">{text[10]}</p>
    <h1 className="mt-2 text-3xl font-bold text-white sm:text-4xl">{text[11]}</h1>
    <p className="mt-3 text-slate-400">{isBrazilian ? "Eventos e killboard sem limites. Pix é pagamento único; no cartão, a renovação é automática." : stripeText.renewalNote}</p>
    {activePremium && <p role="status" className="mt-6 flex items-center gap-3 rounded-xl border border-amber-300/35 bg-amber-400/10 p-4 text-sm font-semibold text-amber-100 shadow-[0_0_24px_rgba(251,191,36,.08)]"><span className="grid h-9 w-9 shrink-0 place-items-center rounded-lg bg-amber-300/15 text-amber-300"><svg aria-hidden="true" viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="2"><path d="m3 7 4 4 5-7 5 7 4-4-2 11H5L3 7Z" /><path d="M5 21h14" /></svg></span>{premiumActiveMessage(language)}</p>}
    {pending && <div className="mt-6 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-violet-400/30 bg-violet-500/10 p-4 text-sm text-slate-200" role="status">
      <span>{order?.paymentMethod === "CREDIT_CARD" ? cardText.pending : order?.status === "PENDING" && seconds > 0 ? text[14].replace("{time}", time) : text[15]}</span>
      {order?.status === "PENDING" && seconds > 0 && <button type="button" onClick={() => setModalOpen(true)} className="cursor-pointer rounded-lg bg-violet-600 px-4 py-2 font-bold text-white">{order.paymentMethod === "CREDIT_CARD" ? cardText.continue : text[16]}</button>}
    </div>}
    {billing.recurringSubscription && <div className="mt-4 rounded-xl border border-white/10 bg-white/[.03] p-4 text-sm text-slate-300" role="status">
      <p>{renewalCanceled || billing.recurringSubscription.cancelAtPeriodEnd ? cardText.cancelSuccess.replace("{date}", billing.recurringSubscription.currentPeriodEnd ? new Intl.DateTimeFormat(language, { dateStyle: "medium", timeStyle: "short", timeZone: "UTC" }).format(new Date(billing.recurringSubscription.currentPeriodEnd)) : "—") : renewalMessage || cardText.renewalNote}</p>
      {!renewalCanceled && !billing.recurringSubscription.cancelAtPeriodEnd && <button type="button" onClick={cancelRenewal} disabled={cancelingRenewal} className="mt-3 rounded-lg border border-white/15 px-3 py-2 text-xs font-semibold text-slate-200 hover:bg-white/5 disabled:opacity-50">{cancelingRenewal ? verificationLabel : cardText.cancelButton}</button>}
    </div>}
    {stripeSubscriptionFailed && <p role="alert" className="mt-4 text-sm text-red-300">{stripeStatusFailureMessage(language)}</p>}
    {showStripeRenewalStatus && <div className="mt-4 rounded-xl border border-white/10 bg-white/[.03] p-4 text-sm text-slate-300" role="status">
      <p>{stripeRenewalMessage || (stripeSubscription?.cancellationConfirmed && stripePremiumUntilActive ? stripeText.cancelSuccess.replace("{date}", new Intl.DateTimeFormat(language, { dateStyle: "medium", timeStyle: "short", timeZone: "UTC" }).format(new Date(stripePeriodEnd))) : stripeText.renewalNote)}</p>
      {stripeSubscription?.canCancel && !stripeSubscription.cancelAtPeriodEnd && <button type="button" onClick={cancelStripeRenewal} disabled={stripeCanceling || stripeSubscriptionLoading} className="mt-3 rounded-lg border border-white/15 px-3 py-2 text-xs font-semibold text-slate-200 hover:bg-white/5 disabled:opacity-50">{stripeCanceling ? stripeText.checking : stripeText.cancelButton}</button>}
    </div>}
    {language === "pt-BR" && <div className="mt-9 grid gap-5 xl:grid-cols-3" aria-busy={restoring} aria-label={restoring ? verificationLabel : undefined}>
      {restoring ? plans.map((plan) => <PlanCardSkeleton key={plan.months} />) : plans.map((plan) => {
        const pixSubmitting = busy && selectedMethod === "PIX" && selectedPlanMonths === plan.months;
        const cardSubmitting = busy && selectedMethod === "CREDIT_CARD" && selectedPlanMonths === plan.months;
        return <article key={plan.months} className="relative overflow-hidden rounded-3xl border border-white/12 bg-[#171329] p-6 shadow-2xl">
          <div className="absolute inset-0 bg-[url('/dashboard-plans-fantasy.png')] bg-cover bg-center opacity-20" />
          <div className="relative"><span className="rounded-full border border-white/20 px-3 py-1 text-xs font-bold">{plan.badge}</span><p className="mt-16 text-sm text-slate-300">Premium</p><h2 className="mt-1 text-3xl font-bold text-white">{plan.duration}</h2><p className="mt-4 text-3xl font-black text-white">{plan.price}</p><p className="mt-1 text-sm text-slate-400">a cada {plan.cadence} no cartão</p><p className="mt-5 text-sm text-slate-200">✓ {text[17]}</p><button type="button" disabled={busy || verificationFailed || pending || activePremium} aria-busy={pixSubmitting} onClick={() => buy(plan.months)} className="mt-6 w-full cursor-pointer rounded-xl bg-violet-600 px-4 py-3 text-sm font-bold text-white disabled:cursor-not-allowed disabled:opacity-50">{pixSubmitting ? <span aria-label={text[24]} className="mx-auto block h-5 w-5 animate-spin rounded-full border-2 border-white/30 border-t-white" /> : text[18]}</button><button type="button" disabled={busy || verificationFailed || pending || activePremium} aria-busy={cardSubmitting} onClick={() => buy(plan.months, "CREDIT_CARD")} className="mt-3 w-full cursor-pointer rounded-xl border border-white/15 bg-white/5 px-4 py-3 text-sm font-bold text-white transition hover:bg-white/10 disabled:cursor-not-allowed disabled:opacity-50">{cardSubmitting ? <span aria-label={cardText.preparing} className="mx-auto block h-5 w-5 animate-spin rounded-full border-2 border-white/30 border-t-white" /> : cardText.button}</button></div>
        </article>;
      })}
    </div>}
    {!isBrazilian && <div className="mt-9 grid gap-5 xl:grid-cols-3" aria-busy={busy || stripeSubscriptionLoading}>
      {plans.map((plan) => <article key={plan.months} className="relative overflow-hidden rounded-3xl border border-white/12 bg-[#171329] p-6 shadow-2xl">
        <div className="absolute inset-0 bg-[url('/dashboard-plans-fantasy.png')] bg-cover bg-center opacity-20" />
        <div className="relative"><span className="rounded-full border border-white/20 px-3 py-1 text-xs font-bold">{plan.badge}</span><p className="mt-16 text-sm text-slate-300">Premium</p><h2 className="mt-1 text-3xl font-bold text-white">{plan.duration}</h2><p className="mt-4 text-3xl font-black text-white">{isBrazilian ? plan.price : new Intl.NumberFormat(language, { style: "currency", currency: "USD" }).format(plan.amountUsd)}</p><p className="mt-1 text-sm text-slate-400">{plan.cadence}</p><p className="mt-5 text-sm text-slate-200">✓ {text[17]}</p><button type="button" disabled={busy || stripeSubscriptionLoading || activePremium} aria-busy={busy && selectedPlanMonths === plan.months} onClick={() => startStripeCheckout(plan.months)} className="mt-6 w-full cursor-pointer rounded-xl bg-violet-600 px-4 py-3 text-sm font-bold text-white disabled:cursor-not-allowed disabled:opacity-50">{busy && selectedPlanMonths === plan.months ? stripeText.preparing : stripeText.button}</button></div>
      </article>)}
    </div>}
    {isBrazilian && <p className="mt-4 text-center text-xs text-slate-500">{cardText.renewalNote}</p>}
    {!modalOpen && error && <p role="alert" className="mt-6 text-red-300">{error}</p>}
    {order?.status === "PAID" && !modalOpen && <p role="status" className="mt-6 font-bold text-green-400">{text[19]}</p>}
    <dialog ref={dialog} onClose={() => setModalOpen(false)} aria-labelledby="pix-title" className="m-auto max-h-[92vh] w-[min(92vw,27rem)] overflow-y-auto rounded-[1.75rem] border border-violet-300/20 bg-[#11121b] p-0 text-white shadow-[0_24px_90px_rgba(0,0,0,.65)] backdrop:bg-black/75 backdrop:backdrop-blur-sm">
      <div className="border-b border-white/10 bg-gradient-to-r from-violet-500/15 via-[#171329] to-[#11121b] px-6 pb-5 pt-5">
        <div className="flex items-start justify-between gap-4">
          <div>
            <p className="text-xs font-bold uppercase tracking-[0.18em] text-violet-300">Premium</p>
            <h2 id="pix-title" className="mt-1 text-xl font-bold">{order?.paymentMethod === "CREDIT_CARD" ? cardText.title : text[20]}</h2>
          </div>
          <button type="button" onClick={() => setModalOpen(false)} aria-label={text[21]} className="cursor-pointer rounded-full border border-white/10 bg-white/5 p-2 text-slate-300 transition hover:bg-white/10 hover:text-white">
            <svg aria-hidden="true" viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="2"><path d="m6 6 12 12M18 6 6 18" /></svg>
          </button>
        </div>
        {order && <div className="mt-4 flex items-center justify-between text-sm">
          <span className="text-slate-300">{order.months} {order.months === 1 ? text[22] : text[23]}</span>
          <span className="font-bold text-white">{new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" }).format(order.amountCents / 100)}</span>
        </div>}
      </div>
      <div className="px-6 py-6">
        {busy && <div role="status" className="flex flex-col items-center py-12 text-center">
          <span className="h-10 w-10 animate-spin rounded-full border-2 border-violet-300/25 border-t-violet-300" />
          <p className="mt-5 font-semibold text-white">{selectedMethod === "CREDIT_CARD" ? cardText.preparing : text[24]}</p>
          <p className="mt-2 text-sm text-slate-400">{text[25]}</p>
        </div>}
        {error && <p role="alert" className="rounded-xl border border-rose-400/20 bg-rose-500/10 p-4 text-sm text-rose-200">{error}</p>}
        {order?.status === "PAID" && <div role="status" className="rounded-xl border border-emerald-400/20 bg-emerald-500/10 p-5 text-center font-semibold text-emerald-300">{text[19]}</div>}
        {order && order.status !== "PAID" && <>
          {order.paymentMethod === "PIX" && <p className="text-center text-sm text-slate-300">{text[26]}</p>}
          {order.paymentMethod === "CREDIT_CARD" && order.status === "PENDING" && order.checkoutUrl && seconds > 0 && <a href={order.checkoutUrl} target="_blank" rel="noreferrer" className="mt-5 flex w-full items-center justify-center rounded-xl bg-violet-600 px-4 py-3 text-sm font-bold text-white hover:bg-violet-500">{cardText.continue}</a>}
          {order.paymentMethod === "PIX" && order.status === "PENDING" && order.qrImage && seconds > 0 && <div className="mx-auto mt-5 grid h-56 w-56 place-items-center rounded-2xl border border-white/70 bg-white p-3 shadow-[0_8px_32px_rgba(139,92,246,.18)]">
            <img alt={text[27]} className="h-full w-full object-contain" src={`data:image/png;base64,${order.qrImage}`} />
          </div>}
          {order.paymentMethod === "PIX" && order.status === "PENDING" && seconds > 0 && <p className="mt-4 text-center text-sm text-slate-400">{text[28]}</p>}
          {order.paymentMethod === "PIX" && order.status === "PENDING" && order.qrPayload && seconds > 0 && <>
            <textarea readOnly aria-label={text[29]} value={order.qrPayload} onFocus={(event) => event.currentTarget.select()} className="mt-3 block h-[4.5rem] w-full resize-none rounded-xl border border-white/10 bg-black/25 p-3 font-mono text-xs leading-5 text-slate-300 outline-none focus:border-violet-400/50" />
            <button type="button" onClick={copyPixCode} className={`mt-3 flex w-full cursor-pointer items-center justify-center gap-2 rounded-xl px-4 py-3 text-sm font-bold transition ${copied ? "bg-emerald-500/15 text-emerald-300 ring-1 ring-emerald-400/30" : "bg-violet-600 text-white hover:bg-violet-500"}`}>
              {copied ? <svg aria-hidden="true" viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="2.5"><path d="m5 12 4 4L19 6" /></svg> : <svg aria-hidden="true" viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="2"><rect x="8" y="8" width="12" height="12" rx="2" /><path d="M16 8V5a1 1 0 0 0-1-1H5a1 1 0 0 0-1 1v10a1 1 0 0 0 1 1h3" /></svg>}
              {copied ? text[30] : text[31]}
            </button>
            <p role="status" aria-live="polite" className="sr-only">{copied ? text[32] : ""}</p>
          </>}
          <div className="mt-5 flex items-center justify-center gap-2 rounded-lg bg-white/[.04] px-3 py-2 text-sm">
            <span className="text-slate-400">{order.status === "PENDING" && seconds > 0 ? text[33] : text[34]}</span>
            {order.status === "PENDING" && seconds > 0 && <span className="font-bold tabular-nums text-violet-200">{time}</span>}
          </div>
        </>}
      </div>
    </dialog>
  </>;
}

function PlanCardSkeleton() {
  return <article aria-hidden="true" className="animate-pulse rounded-3xl border border-white/10 bg-[#171329] p-6 shadow-2xl">
    <div className="h-6 w-24 rounded-full bg-white/10" />
    <div className="mt-16 h-4 w-20 rounded bg-white/10" />
    <div className="mt-3 h-9 w-32 rounded bg-white/10" />
    <div className="mt-5 h-4 w-28 rounded bg-white/10" />
    <div className="mt-2 h-4 w-36 rounded bg-white/10" />
    <div className="mt-6 h-4 w-44 rounded bg-white/10" />
    <div className="mt-6 h-11 w-full rounded-xl bg-white/10" />
    <div className="mt-3 h-11 w-full rounded-xl bg-white/10" />
  </article>;
}
