import { auth } from "@/auth";
import { DashboardGuildShell } from "@/components/dashboard/dashboard-guild-shell";
import { DashboardDataState } from "@/components/dashboard/dashboard-data-state";
import { DashboardAuthenticationError, DashboardReauthenticationError, DiscordGuildFetchError, getDashboardGuildsForServerComponent } from "@/lib/dashboard-guilds";
import { getDashboardBillingState } from "@/lib/billing";
import { isCurrentUserBotOwner } from "@/lib/admin-auth";
import { notFound, redirect } from "next/navigation";
import { isLocale } from "@/config/i18n.config";

export default async function GuildDashboardLayout({
  children,
  params,
}: {
  children: React.ReactNode;
  params: Promise<{ lang: string; guildId: string }>;
}) {
  const { lang, guildId } = await params;
  const language = isLocale(lang) ? lang : "en-US";
  const session = await auth();
  const isBotOwner = await isCurrentUserBotOwner();

  if (!session?.user) redirect("/login");

  let guilds;
  try {
    guilds = await getDashboardGuildsForServerComponent();
  } catch (error) {
    if (error instanceof DashboardAuthenticationError || error instanceof DashboardReauthenticationError || (error instanceof DiscordGuildFetchError && error.status === 401)) {
      return <DashboardDataState language={language} kind="reauthentication-required" retryHref={`/dashboard/${encodeURIComponent(guildId)}`} />;
    }
    return <DashboardDataState language={language} kind={error instanceof DiscordGuildFetchError && error.status === 429 ? "rate-limited" : "unavailable"} retryHref={`/dashboard/${encodeURIComponent(guildId)}`} />;
  }

  const guild = guilds.find((candidate) => candidate.id === guildId && candidate.botConfigured);
  if (!guild) notFound();

  let billing: Awaited<ReturnType<typeof getDashboardBillingState>>;
  try {
    billing = await getDashboardBillingState(guild.id);
  } catch {
    return <DashboardDataState language={language} kind="unavailable" retryHref={`/dashboard/${encodeURIComponent(guild.id)}`} />;
  }

  return <DashboardGuildShell guild={guild} guilds={guilds} language={language} user={session.user} billing={billing} isBotOwner={isBotOwner}>{children}</DashboardGuildShell>;
}
