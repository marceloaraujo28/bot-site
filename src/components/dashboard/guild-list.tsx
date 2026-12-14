import { DashboardGuild } from "@/lib/dashboard-guilds";
import { Crown, ExternalLink, ShieldCheck, Sparkles } from "lucide-react";
import Link from "next/link";
import { Locale } from "@/config/i18n.config";
import { dashboardText } from "./messages";

type GuildListProps = {
  language: Locale;
  guilds: DashboardGuild[];
};

function GuildAvatar({ guild }: { guild: DashboardGuild }) {
  if (!guild.icon) {
    return <div className="flex h-14 w-14 shrink-0 items-center justify-center rounded-2xl bg-gradient-to-br from-[#7058dc] to-[#c34cd8] text-xl font-bold text-white">{guild.name.slice(0, 1).toUpperCase()}</div>;
  }

  return <img src={`https://cdn.discordapp.com/icons/${guild.id}/${guild.icon}.png?size=128`} alt="" className="h-14 w-14 shrink-0 rounded-2xl border border-white/10 object-cover" />;
}

export function GuildList({ language, guilds }: GuildListProps) {
  const t = (pt: string, en: string, es: string, ru: string, pl: string, tr: string) => dashboardText(language, pt, en, es, ru, pl, tr);

  if (guilds.length === 0) {
    return <Notice tone="slate" text={t("Nenhum servidor em que você seja dono ou Administrador foi encontrado.", "No server where you are an owner or Administrator was found.", "No se encontró ningún servidor donde seas propietario o administrador.", "Не найдено серверов, где вы являетесь владельцем или администратором.", "Nie znaleziono serwerów, których jesteś właścicielem lub administratorem.", "Sahibi veya yöneticisi olduğunuz bir sunucu bulunamadı.")} />;
  }

  return (
    <section className="mt-10">
      <div className="mb-5 flex items-end justify-between gap-4">
        <div>
          <p className="text-xs font-bold uppercase tracking-[0.18em] text-violet-300">{t("Servidores", "Servers", "Servidores", "Серверы", "Serwery", "Sunucular")}</p>
          <h2 className="mt-1 text-2xl font-bold text-white">{t("Escolha uma guild para continuar", "Choose a guild to continue", "Elige un servidor para continuar", "Выберите сервер, чтобы продолжить", "Wybierz serwer, aby kontynuować", "Devam etmek için bir sunucu seçin")}</h2>
        </div>
        <span className="hidden rounded-full border border-white/10 bg-white/[0.035] px-3 py-1 text-xs text-slate-400 sm:block">{guilds.length} {t("autorizado(s)", "authorized", "autorizado(s)", "доступно", "dozwolonych", "yetkili")}</span>
      </div>
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
        {guilds.map((guild) => (
          <article key={guild.id} className="group relative overflow-hidden rounded-2xl border border-slate-700/70 bg-[#11131a] p-5 shadow-[0_16px_45px_rgba(0,0,0,0.24)] transition hover:-translate-y-0.5 hover:border-violet-400/45">
            <div className="flex items-start gap-4"><GuildAvatar guild={guild} /><div className="min-w-0 flex-1"><p className="truncate font-semibold text-white">{guild.name}</p><p className="mt-1 flex items-center gap-1.5 text-xs text-slate-400">{guild.isOwner ? <Crown className="h-3.5 w-3.5 text-amber-300" /> : <ShieldCheck className="h-3.5 w-3.5 text-sky-300" />}{guild.isOwner ? t("Dono do servidor", "Server owner", "Propietario del servidor", "Владелец сервера", "Właściciel serwera", "Sunucu sahibi") : t("Administrador", "Administrator", "Administrador", "Администратор", "Administrator", "Yönetici")}</p></div></div>
            <div className="mt-5 flex items-center justify-between gap-3 border-t border-white/7 pt-4">
              {guild.botConfigured ? <span className="inline-flex items-center gap-2 rounded-full border border-emerald-500/35 bg-emerald-500/10 px-2.5 py-1 text-xs font-semibold text-emerald-300"><span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />{t("Bot ativo", "Bot active", "Bot activo", "Бот активен", "Bot aktywny", "Bot aktif")}</span> : guild.botInstalled ? <span className="inline-flex items-center gap-1.5 text-xs font-medium text-amber-200"><Sparkles className="h-3.5 w-3.5 text-amber-300" />{t("Bot instalado", "Bot installed", "Bot instalado", "Бот установлен", "Bot zainstalowany", "Bot yüklü")}</span> : <span className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-400"><Sparkles className="h-3.5 w-3.5 text-violet-300" />{t("Pronto para instalar", "Ready to install", "Listo para instalar", "Готов к установке", "Gotowy do instalacji", "Yüklemeye hazır")}</span>}
              {guild.botConfigured ? <Link href={`/dashboard/${guild.id}`} className="inline-flex items-center gap-1.5 rounded-lg bg-violet-500 px-3 py-2 text-xs font-bold text-white transition hover:bg-violet-400">{t("Abrir painel", "Open dashboard", "Abrir panel", "Открыть панель", "Otwórz panel", "Paneli aç")}</Link> : guild.botInstalled ? <span className="max-w-[12rem] text-right text-xs leading-5 text-amber-100/80">{t("Use /setup ou /killboard-setup no Discord", "Use /setup or /killboard-setup in Discord", "Usa /setup o /killboard-setup en Discord", "Используйте /setup или /killboard-setup в Discord", "Użyj /setup lub /killboard-setup na Discordzie", "Discord'da /setup veya /killboard-setup kullanın")}</span> : guild.installUrl ? <a href={guild.installUrl} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1.5 rounded-lg border border-sky-400/35 bg-sky-400/10 px-3 py-2 text-xs font-bold text-sky-200 transition hover:bg-sky-400/20">{t("Instalar bot", "Install bot", "Instalar bot", "Установить бота", "Zainstaluj bota", "Botu yükle")}<ExternalLink className="h-3.5 w-3.5" /></a> : null}
            </div>
          </article>
        ))}
      </div>
    </section>
  );
}

function Notice({ tone, text }: { tone: "amber" | "red" | "slate"; text: string }) {
  const toneClass = { amber: "border-amber-400/25 bg-amber-400/8 text-amber-100", red: "border-red-400/25 bg-red-400/8 text-red-100", slate: "border-white/10 bg-white/[0.03] text-slate-300" }[tone];
  return <p className={`mt-10 rounded-2xl border p-5 ${toneClass}`}>{text}</p>;
}
