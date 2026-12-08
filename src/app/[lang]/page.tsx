import { ArrowUpRight, DollarSign, Globe, LayoutDashboard, Package, Store, Swords } from "lucide-react";
import { LANGUAGE_OPTIONS, Locale } from "@/config/i18n.config";
import { use } from "react";
import type { ReactNode } from "react";
import Header from "@/components/header/header";
import { getDictionaryServer } from "@/dictionaries/server";
import { getBotInstallUrl } from "@/lib/bot-install";
import Image from "next/image";

export default function Home({ params }: { params: Promise<{ lang: Locale }> }) {
  const { lang } = use(params);
  const t = getDictionaryServer(lang);

  return (
    <main className="flex flex-col">
      <Header t={t} installUrl={getBotInstallUrl()} />
      <section id="recursos" className="relative mx-auto mb-24 mt-16 max-w-[1300px] scroll-mt-12 px-6 pb-4 md:mt-20">
        <div className="mx-auto mb-12 max-w-3xl text-center">
          <p className="mb-3 text-xs font-bold uppercase tracking-[0.24em] text-violet-300">{t.HomePage.featuresEyebrow}</p>
          <h2 className="bg-gradient-to-r from-white via-violet-100 to-violet-300 bg-clip-text text-3xl font-bold text-transparent md:text-4xl">
            {t.HomePage.aboutBot}
          </h2>
          <p className="mt-4 text-base leading-relaxed text-slate-400">{t.HomePage.featuresDescription}</p>
        </div>

        <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
          <FeatureCard icon={<Package className="h-5 w-5" />} title={t.HomePage.splitLoot} description={t.HomePage.splitLootDescription} />
          <FeatureCard icon={<Store className="h-5 w-5" />} title={t.HomePage.marketPrice} description={t.HomePage.marketPriceDescription} />
          <FeatureCard icon={<DollarSign className="h-5 w-5" />} title={t.HomePage.balanceManagement} description={t.HomePage.balanceManagementDescription} />
          <FeatureCard icon={<Swords className="h-5 w-5" />} title={t.HomePage.killboard} description={t.HomePage.killboardDescription} accent />
          <FeatureCard icon={<LayoutDashboard className="h-5 w-5" />} title={t.HomePage.dashboard} description={t.HomePage.dashboardDescription} accent />
          <FeatureCard icon={<Globe className="h-5 w-5" />} title={t.HomePage.multilingual} description={t.HomePage.multilingualDescription} />
        </div>

        <div className="mt-12 rounded-2xl border border-violet-300/15 bg-gradient-to-br from-violet-500/[0.09] via-[#201d3a]/75 to-[#201d3a]/40 p-6 shadow-[0_20px_70px_rgba(8,6,30,.2)] md:p-8">
          <div className="flex flex-col gap-5 md:flex-row md:items-center md:justify-between">
            <div>
              <h3 className="text-lg font-bold text-white">{t.HomePage.languagesTitle}</h3>
              <p className="mt-1 text-sm text-slate-400">{t.HomePage.languagesDescription}</p>
            </div>
            <div className="flex flex-wrap gap-2.5">
              {LANGUAGE_OPTIONS.map((language) => (
                <span key={language.value} className="inline-flex items-center gap-2 rounded-full border border-white/10 bg-[#151329]/70 px-3.5 py-2 text-sm font-medium text-slate-200">
                  <Image src={language.flagSrc} alt="" aria-hidden="true" width={20} height={14} className="h-3.5 w-5 rounded-[2px] object-cover shadow-sm" />{language.label}
                </span>
              ))}
            </div>
          </div>
        </div>
      </section>
    </main>
  );
}

function FeatureCard({
  icon,
  title,
  description,
  accent = false,
}: {
  icon: ReactNode;
  title: string;
  description: string;
  accent?: boolean;
}) {
  return (
    <article className="group relative flex min-h-[190px] flex-col overflow-hidden rounded-2xl border border-violet-200/10 bg-gradient-to-br from-[#252144] via-[#211e3c] to-[#1e1b36] p-6 text-white shadow-[0_12px_35px_rgba(5,4,20,.16)] transition duration-300 hover:-translate-y-1 hover:border-violet-300/30 hover:shadow-[0_18px_45px_rgba(92,67,190,.17)]">
      <div aria-hidden="true" className={`absolute -right-12 -top-12 h-36 w-36 rounded-full blur-3xl transition-opacity ${accent ? "bg-violet-400/15 opacity-100" : "bg-indigo-400/10 opacity-0 group-hover:opacity-100"}`} />
      <div className="relative mb-5 flex items-center justify-between">
        <span className={`inline-flex h-11 w-11 items-center justify-center rounded-xl border ${accent ? "border-violet-300/25 bg-violet-400/15 text-violet-200" : "border-white/10 bg-white/[0.05] text-slate-200"}`}>
          {icon}
        </span>
        {accent && <ArrowUpRight className="h-4 w-4 text-violet-300/65 transition group-hover:-translate-y-0.5 group-hover:translate-x-0.5" />}
      </div>
      <h3 className="relative mb-2 text-lg font-semibold tracking-tight text-white">{title}</h3>
      <p className="relative text-sm leading-relaxed text-slate-400">{description}</p>
    </article>
  );
}
