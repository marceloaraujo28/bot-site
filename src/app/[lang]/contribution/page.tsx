"use client";

import { use, useEffect, useState } from "react";
import Image from "next/image";
import Link from "next/link";
import { getDictionaryClient } from "@/dictionaries/client";
import { Locale } from "@/config/i18n.config";

export default function ContributionPage({ params }: { params: Promise<{ lang: Locale }> }) {
  const { lang } = use(params);
  const t = getDictionaryClient(lang);

  const [copied, setCopied] = useState(false);

  const handleClick = async () => {
    const codigoPix =
      "00020126580014BR.GOV.BCB.PIX0136d285bbea-bb6d-4a5a-8711-9cbd47a14aaa5204000053039865802BR5922Marcelo Messias Araujo6009SAO PAULO62140510gLjxiK7ZOj63040767";
    await navigator.clipboard.writeText(codigoPix);
    setCopied(true);

    setTimeout(() => {
      setCopied(false);
    }, 3000);
  };

  useEffect(() => {
    const scriptId = "paypal-donate-sdk";

    // Evita adicionar o script mais de uma vez
    if (!document.getElementById(scriptId)) {
      const script = document.createElement("script");
      script.id = scriptId;
      script.src = "https://www.paypalobjects.com/donate/sdk/donate-sdk.js";
      script.setAttribute("charset", "UTF-8");
      script.onload = () => {
        renderPaypalButton();
      };
      document.body.appendChild(script);
    } else {
      renderPaypalButton();
    }

    function renderPaypalButton() {
      const container = document.getElementById("paypal-donate-button");
      if (container && container.children.length === 0) {
        // @ts-expect-error: PayPal types not available globally, injected via external script
        window.PayPal?.Donation.Button({
          env: "production",
          hosted_button_id: "G69XAGBJGZKLQ",
          image: {
            src: "https://www.paypalobjects.com/en_US/i/btn/btn_donateCC_LG.gif",
            alt: "Donate with PayPal button",
            title: "PayPal - The safer, easier way to pay online!",
          },
        }).render("#paypal-donate-button");
      }
    }
  }, []);

  return (
    <section className="min-h-screen px-4 py-10 sm:px-6 lg:px-8">
      <div className="mx-auto max-w-6xl">
      <header className="mx-auto max-w-3xl text-center">
      <p className="text-xs font-bold uppercase tracking-[0.24em] text-violet-300">Albion Event Bot</p>
      <h1 className="mt-3 text-3xl font-bold tracking-tight text-white sm:text-4xl">
        {t.ContributionPage.titleInitial} <span className="text-indigo-500">Albion Event Bot</span>{" "}
        {t.ContributionPage.titleMid} <span className="text-green-400">Online</span>
      </h1>
      <p className="mt-4 text-base leading-7 text-slate-400">{t.ContributionPage.subtitle}</p>
      </header>

      <div className="mx-auto mt-8 w-full max-w-5xl rounded-3xl border border-violet-200/10 bg-gradient-to-br from-[#211d3f] via-[#17172b] to-[#11131d] p-5 shadow-[0_24px_80px_rgba(73,45,146,0.18)] sm:p-8">
        <div className="mx-auto max-w-3xl text-center">
          <p className="text-base leading-7 text-slate-200 sm:text-lg">{t.ContributionPage.description}</p>
          <p className="mt-4 text-sm leading-6 text-slate-300" role="note">
            {t.ContributionPage.premiumNote}{" "}
            <Link href="/dashboard" className="font-semibold text-violet-300 underline decoration-violet-300/40 underline-offset-4 transition hover:text-violet-200">
              {t.ContributionPage.plansLink}
            </Link>
          </p>
        </div>

        <div className="mx-auto mt-8 max-w-3xl">
        <p className="text-sm font-bold uppercase tracking-[0.18em] text-amber-300">{t.ContributionPage.contributionString}</p>
        <ul className="mt-4 grid list-disc gap-x-8 gap-y-3 pl-5 text-sm leading-6 text-slate-200 marker:text-violet-400 sm:grid-cols-2">
          <li>{t.ContributionPage.contribuitionList.item1}</li>
          <li>{t.ContributionPage.contribuitionList.item2}</li>
          <li>{t.ContributionPage.contribuitionList.item3}</li>
          <li>{t.ContributionPage.contribuitionList.item4}</li>
        </ul>
        </div>

        <div className="mt-10 grid gap-5 md:grid-cols-2">
          <div className="rounded-2xl border border-white/10 bg-black/10 p-6 text-center">
            <h2 className="text-lg font-semibold text-amber-300">{t.ContributionPage.pixText}</h2>
            <p className="mt-2 text-sm text-slate-400">{t.ContributionPage.pixDescription}</p>
            <Image alt={t.ContributionPage.pixAlt} src="/transferirPix.png" width={250} height={250} className="mx-auto mt-5 rounded-lg bg-white p-2" />

            <button
              type="button"
              onClick={() => handleClick()}
              aria-live="polite"
              className="mt-5 rounded-xl bg-[#1a1832] px-4 py-2.5 text-sm font-semibold text-white transition hover:bg-amber-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-300"
            >
              {copied ? t.ContributionPage.copiedText : t.ContributionPage.copyPixText}
            </button>
          </div>

          <div className="rounded-2xl border border-white/10 bg-black/10 p-6 text-center">
            <h2 className="text-lg font-semibold text-sky-300">{t.ContributionPage.paypalText}</h2>
            <p className="mt-2 text-sm text-slate-400">{t.ContributionPage.paypalDescription}</p>
            <div id="paypal-donate-button" className="mt-8 flex min-h-12 items-center justify-center" aria-label={t.ContributionPage.paypalText}></div>
          </div>
        </div>

        <p className="mt-8 text-center text-sm text-slate-400">{t.ContributionPage.finalText}</p>
      </div>
      </div>
    </section>
  );
}
