"use client";

import { signOutForLocale } from "@/actions/auth";
import { LANGUAGE_OPTIONS, Locale } from "@/config/i18n.config";
import { getDictionaryClient } from "@/dictionaries/client";
import { BookOpen, ChevronDown, Headphones, Home as HomeIcon, LayoutDashboard, LogIn, LogOut, Menu, ShieldCheck, X } from "lucide-react";
import Image from "next/image";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useState } from "react";

type NavbarProps = {
  lang: Locale;
  user: { name?: string | null; image?: string | null } | null;
  isBotOwner?: boolean;
};

const languageOptions = LANGUAGE_OPTIONS;
const accountText = {
  "pt-BR": { servers: "Meus servidores", admin: "Administrador", signOut: "Sair", signIn: "Entrar", account: "Menu da conta", language: "Alterar idioma", menu: "Abrir menu" },
  "en-US": { servers: "My servers", admin: "Administrator", signOut: "Sign out", signIn: "Sign in", account: "Account menu", language: "Change language", menu: "Toggle menu" },
  "es-ES": { servers: "Mis servidores", admin: "Administrador", signOut: "Cerrar sesión", signIn: "Iniciar sesión", account: "Menú de cuenta", language: "Cambiar idioma", menu: "Abrir menú" },
  ru: { servers: "Мои серверы", admin: "Администратор", signOut: "Выйти", signIn: "Войти", account: "Меню аккаунта", language: "Изменить язык", menu: "Открыть меню" },
  pl: { servers: "Moje serwery", admin: "Administrator", signOut: "Wyloguj się", signIn: "Zaloguj się", account: "Menu konta", language: "Zmień język", menu: "Otwórz menu" },
  tr: { servers: "Sunucularım", admin: "Yönetici", signOut: "Çıkış yap", signIn: "Giriş yap", account: "Hesap menüsü", language: "Dili değiştir", menu: "Menüyü aç" },
} satisfies Record<Locale, Record<string, string>>;

export function Navbar({ lang, user, isBotOwner = false }: NavbarProps) {
  const t = getDictionaryClient(lang);
  const account = accountText[lang];
  const pathname = usePathname();
  const router = useRouter();
  const [isOpen, setIsOpen] = useState(false);
  const [isLanguageOpen, setIsLanguageOpen] = useState(false);
  const [isAccountOpen, setIsAccountOpen] = useState(false);
  const currentLanguage = languageOptions.find((option) => option.value === lang) ?? languageOptions[0];

  async function changeLanguage(nextLocale: Locale) {
    if (nextLocale === lang) {
      setIsLanguageOpen(false);
      return;
    }

    const response = await fetch("/api/locale", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ locale: nextLocale }),
    });

    if (!response.ok) return;

    setIsLanguageOpen(false);
    router.replace(`${pathname || "/"}${window.location.search}${window.location.hash}`);
    router.refresh();
  }

  const navLinks = [
    { href: "/", label: t.navBar.home, icon: HomeIcon },
    { href: "/docs", label: t.navBar.docs, icon: BookOpen },
    { href: "https://discord.gg/AjGZbc5b2s", label: t.navBar.support, icon: Headphones, external: true },
  ];

  return (
    <nav className="border-b border-white/10 bg-[#201d3c] text-white shadow-[0_10px_35px_rgba(0,0,0,0.2)]">
      <div className="mx-auto flex max-w-[1500px] items-center justify-between gap-4 px-4 py-3 lg:px-8">
        <Link href="/" className="flex cursor-pointer shrink-0 items-center gap-2" aria-label="Albion Event Bot home">
          <Image src="/logo.png" alt="" width={34} height={34} className="rounded-lg" />
          <span className="hidden text-sm font-bold sm:block">Albion Event Bot</span>
        </Link>

        <div className="hidden items-center gap-6 lg:flex">
          {navLinks.map((link) => {
            const content = <><link.icon aria-hidden="true" className="h-4 w-4 text-violet-300" />{link.label}</>;
            return link.external ? <a key={link.href} href={link.href} target="_blank" rel="noreferrer" className="inline-flex cursor-pointer items-center gap-2 text-sm font-semibold text-slate-300 transition hover:text-white">{content}</a> : <Link key={link.href} href={link.href} className="inline-flex cursor-pointer items-center gap-2 text-sm font-semibold text-slate-300 transition hover:text-white">{content}</Link>;
          })}
        </div>

        <div className="flex items-center gap-2">
          <div className="relative">
            <button type="button" onClick={() => setIsLanguageOpen((value) => !value)} className="flex cursor-pointer items-center gap-1.5 rounded-lg px-2 py-2 text-xs font-semibold text-slate-200 transition hover:bg-white/6" aria-expanded={isLanguageOpen} aria-label={account.language}>
              <Image src={currentLanguage.flagSrc} alt="" aria-hidden="true" width={20} height={14} className="h-3.5 w-5 rounded-[2px] object-cover shadow-sm" /><span className="hidden sm:inline">{currentLanguage.label}</span><ChevronDown className="h-3.5 w-3.5 text-slate-500" />
            </button>
            {isLanguageOpen && <div className="absolute right-0 top-[calc(100%+0.5rem)] z-50 w-40 rounded-xl border border-white/10 bg-[#151720] p-1.5 shadow-2xl">{languageOptions.map((option) => <button key={option.value} type="button" onClick={() => changeLanguage(option.value)} className={`flex w-full cursor-pointer items-center gap-2 rounded-lg px-3 py-2 text-left text-sm transition ${option.value === lang ? "bg-violet-500/15 text-white" : "text-slate-300 hover:bg-white/5"}`}><Image src={option.flagSrc} alt="" aria-hidden="true" width={20} height={14} className="h-3.5 w-5 rounded-[2px] object-cover shadow-sm" />{option.label}</button>)}</div>}
          </div>

          {user ? <div className="relative"><button type="button" onClick={() => setIsAccountOpen((value) => !value)} className="flex h-9 w-9 cursor-pointer items-center justify-center overflow-hidden rounded-full border border-violet-300/30 bg-violet-500/15 text-sm font-bold text-violet-100" aria-expanded={isAccountOpen} aria-label={account.account}>{user.image ? <img src={user.image} alt="" className="h-full w-full object-cover" /> : user.name?.slice(0, 1).toUpperCase() ?? "A"}</button>{isAccountOpen && <div className="absolute right-0 top-[calc(100%+0.5rem)] z-50 w-56 overflow-hidden rounded-xl border border-white/10 bg-[#151720] shadow-2xl"><div className="border-b border-white/8 px-4 py-3"><p className="truncate text-sm font-semibold text-white">{user.name ?? "Discord user"}</p><p className="mt-0.5 text-xs text-slate-500">Discord</p></div><Link href="/dashboard" onClick={() => setIsAccountOpen(false)} className="flex cursor-pointer items-center gap-2 px-4 py-3 text-sm text-slate-200 transition hover:bg-white/5"><LayoutDashboard className="h-4 w-4 text-violet-300" />{account.servers}</Link>{isBotOwner && <Link href="/admin" onClick={() => setIsAccountOpen(false)} className="flex cursor-pointer items-center gap-2 px-4 py-3 text-sm text-amber-100 transition hover:bg-amber-400/10"><ShieldCheck className="h-4 w-4 text-amber-300" />{account.admin}</Link>}<form action={signOutForLocale}><button className="flex w-full cursor-pointer items-center gap-2 px-4 py-3 text-left text-sm text-slate-300 transition hover:bg-white/5"><LogOut className="h-4 w-4 text-slate-400" />{account.signOut}</button></form></div>}</div> : <Link href="/login" className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-violet-300/30 bg-violet-500/12 px-3 py-2 text-xs font-bold text-violet-100 transition hover:bg-violet-500/25"><LogIn className="h-3.5 w-3.5" />{account.signIn}</Link>}

          <button className="cursor-pointer rounded-lg p-2 text-slate-300 hover:bg-white/6 lg:hidden" onClick={() => setIsOpen((value) => !value)} aria-label={account.menu}>{isOpen ? <X className="h-5 w-5" /> : <Menu className="h-5 w-5" />}</button>
        </div>
      </div>

      {isOpen && <div className="border-t border-white/8 px-4 py-4 lg:hidden"><div className="flex flex-col gap-1">{navLinks.map((link) => {
        const content = <><link.icon aria-hidden="true" className="h-4 w-4 text-violet-300" />{link.label}</>;
        return link.external ? <a key={link.href} href={link.href} target="_blank" rel="noreferrer" onClick={() => setIsOpen(false)} className="inline-flex cursor-pointer items-center gap-2 rounded-lg px-3 py-2.5 text-sm font-semibold text-slate-300 hover:bg-white/5">{content}</a> : <Link key={link.href} href={link.href} onClick={() => setIsOpen(false)} className="inline-flex cursor-pointer items-center gap-2 rounded-lg px-3 py-2.5 text-sm font-semibold text-slate-300 hover:bg-white/5">{content}</Link>;
      })}</div></div>}
    </nav>
  );
}

export default Navbar;
