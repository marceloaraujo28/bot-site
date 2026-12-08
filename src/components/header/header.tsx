"use client";
import { getDictionaryServer } from "@/dictionaries/server";
import { motion } from "framer-motion";
import { ArrowDown, HandHeart, Sparkles } from "lucide-react";
import Image from "next/image";
import Link from "next/link";

type DictionaryType = ReturnType<typeof getDictionaryServer>;

export default function Header({ t, installUrl }: { t: DictionaryType; installUrl: string | null }) {
  const brandTitle = t.HomePage.title.replace(/\s+Bot$/i, "");

  return (
    <section
      className="relative isolate overflow-hidden border-b border-violet-300/10"
      style={{
        backgroundImage:
          "linear-gradient(90deg, rgba(26,24,50,.96) 0%, rgba(26,24,50,.91) 48%, rgba(26,24,50,.78) 100%), url('/background.png')",
        backgroundPosition: "center",
        backgroundSize: "cover",
      }}
    >
      <div aria-hidden="true" className="pointer-events-none absolute inset-0 -z-10 overflow-hidden">
        <div className="absolute -left-32 top-10 h-80 w-80 rounded-full bg-violet-600/20 blur-[110px]" />
        <div className="absolute right-[22%] top-1/3 h-72 w-72 rounded-full bg-indigo-500/15 blur-[100px]" />
        <div className="absolute inset-x-0 bottom-0 h-40 bg-gradient-to-t from-[#1a1832] to-transparent" />
      </div>

      <div className="mx-auto flex min-h-[680px] max-w-[1500px] flex-col items-center justify-center gap-8 px-6 py-16 md:min-h-[calc(100vh-60px)] md:flex-row md:gap-4 md:px-10 lg:px-16">
        <motion.div
          initial={{ opacity: 0, y: 36 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.75, ease: "easeOut" }}
          className="relative z-10 flex-1 text-center"
        >
          <div className="mx-auto mb-6 inline-flex items-center gap-2 rounded-full border border-violet-300/20 bg-violet-300/[0.07] px-4 py-2 text-sm font-semibold text-violet-100 shadow-[0_0_35px_rgba(139,92,246,.12)]">
            <Sparkles className="h-4 w-4 text-violet-300" />
            <span>{t.HomePage.heroBadge}</span>
          </div>
          <h1 className="mb-5 text-5xl font-extrabold leading-[1.08] tracking-tight md:text-7xl lg:text-8xl">
            <span className="block bg-gradient-to-r from-white via-violet-100 to-violet-300 bg-clip-text text-transparent drop-shadow-[0_6px_30px_rgba(139,92,246,.15)]">
              {brandTitle}
            </span>
            <span
              className="block bg-gradient-to-r from-violet-100 via-violet-300 to-fuchsia-300 bg-clip-text text-center text-transparent drop-shadow-[0_5px_18px_rgba(167,139,250,.22)]"
              style={{ WebkitTextStroke: "1px rgba(216, 180, 254, 0.28)" }}
            >
              BOT
            </span>
          </h1>
          <p className="mx-auto mb-7 max-w-2xl text-lg leading-relaxed text-slate-200 md:mx-0 md:text-xl">
            {t.HomePage.description}
          </p>
          <p className="mx-auto mb-8 max-w-2xl text-base font-semibold leading-relaxed text-violet-100 md:mx-0 md:text-lg">
            {t.HomePage.subtitle}
          </p>
          <div className="flex flex-col items-center justify-center gap-3 sm:flex-row">
            {installUrl && (
              <Link
                href={installUrl}
                className="inline-flex min-h-[62px] w-full max-w-xs items-center justify-center rounded-xl border border-violet-300/40 bg-violet-500 px-4 py-4 text-lg font-bold text-white shadow-[0_12px_35px_rgba(99,77,230,.28)] transition hover:-translate-y-0.5 hover:bg-violet-400 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-violet-200 sm:w-72 sm:max-w-none"
                target="_blank"
                rel="noopener noreferrer"
              >
                <Image alt="Discord Logo" src="/discord.png" width={24} height={24} className="mr-2" />
                <span className="whitespace-nowrap">{t.HomePage.addToDiscord}</span>
              </Link>
            )}
            <Link
              href="/contribution"
              className="inline-flex min-h-[62px] w-full max-w-xs items-center justify-center rounded-xl border border-white/15 bg-white/[0.06] px-4 py-4 text-lg font-semibold text-violet-50 backdrop-blur-sm transition hover:-translate-y-0.5 hover:border-violet-200/40 hover:bg-white/10 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-violet-200 sm:w-72 sm:max-w-none"
            >
              <HandHeart size={22} className="mr-2 text-violet-200" />
              <span className="whitespace-nowrap">{t.HomePage.makeDonation}</span>
            </Link>
          </div>
          <a href="#recursos" className="mx-auto mt-10 inline-flex items-center gap-2 text-sm font-medium text-slate-400 transition hover:text-violet-200 md:mx-0">
            {t.HomePage.exploreFeatures}<ArrowDown className="h-4 w-4" />
          </a>
        </motion.div>

        <motion.div
          initial={{ opacity: 0, scale: 0.94, x: 24 }}
          animate={{ opacity: 1, scale: 1, x: 0 }}
          transition={{ duration: 0.9, ease: "easeOut", delay: 0.1 }}
          className="relative flex w-full flex-1 items-center justify-center md:min-h-[520px]"
        >
          <div aria-hidden="true" className="absolute h-[70%] w-[70%] rounded-full bg-violet-500/20 blur-[90px]" />
          <Image
            alt="Albion Event Bot Logo"
            src="/alpaca.png"
            width={600}
            height={650}
            priority
            className="relative h-auto max-h-[460px] w-auto max-w-[82%] drop-shadow-[0_30px_55px_rgba(5,4,20,.45)] md:max-h-[600px] md:max-w-full"
          />
        </motion.div>
      </div>
    </section>
  );
}
