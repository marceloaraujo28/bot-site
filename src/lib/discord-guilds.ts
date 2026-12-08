import { unstable_cache } from "next/cache";
import { createHash } from "node:crypto";

const DISCORD_API_BASE_URL = "https://discord.com/api/v10";
const ADMINISTRATOR_PERMISSION = BigInt(8);
const MAX_RATE_LIMIT_RETRY_DELAY_MS = 1000;
const DEFAULT_RATE_LIMIT_RETRY_DELAY_MS = 250;
const MANAGED_GUILDS_CACHE_REVALIDATE_SECONDS = 60 * 5;
const inFlightGuildLookups = new Map<string, Promise<ManagedDiscordGuild[]>>();
const rateLimitCooldowns = new Map<string, number>();

type DiscordGuildResponse = {
  id: string;
  name: string;
  icon: string | null;
  owner?: boolean;
  permissions?: string;
  permissions_new?: string;
};

export type ManagedDiscordGuild = {
  id: string;
  name: string;
  icon: string | null;
  isOwner: boolean;
};

function hasAdministratorPermission(guild: DiscordGuildResponse) {
  const permissions = guild.permissions_new ?? guild.permissions;

  if (!permissions) return false;

  try {
    return (BigInt(permissions) & ADMINISTRATOR_PERMISSION) === ADMINISTRATOR_PERMISSION;
  } catch {
    return false;
  }
}

export class DiscordGuildFetchError extends Error {
  constructor(
    public readonly status: number,
    public readonly rateLimited = false,
    public readonly retryAfterSeconds = 1,
  ) {
    super("Discord guild lookup failed.");
  }
}

async function getRetryAfterSeconds(response: Response) {
  const rawRetryAfter = response.headers.get("retry-after");
  let headerDelay = 0;
  if (rawRetryAfter && /^\d+(?:\.\d+)?$/.test(rawRetryAfter.trim())) {
    const seconds = Number(rawRetryAfter);
    if (Number.isFinite(seconds) && seconds > 0) headerDelay = seconds;
  } else if (rawRetryAfter) {
    const retryAt = Date.parse(rawRetryAfter);
    if (Number.isFinite(retryAt)) {
      const serverDate = Date.parse(response.headers.get("date") ?? "");
      // The response's Date also protects against a client clock ahead of Discord.
      headerDelay = Math.max(0, retryAt - Date.now(), Number.isFinite(serverDate) ? retryAt - serverDate : 0) / 1000;
    }
  }

  let bodyDelay = 0;
  try {
    const body = await response.clone().json() as { retry_after?: unknown };
    if (typeof body.retry_after === "number" && Number.isFinite(body.retry_after) && body.retry_after > 0) {
      bodyDelay = body.retry_after;
    }
  } catch {
    // A missing or non-JSON rate limit body uses the short fallback below.
  }

  return Math.max(headerDelay, bodyDelay) || DEFAULT_RATE_LIMIT_RETRY_DELAY_MS / 1000;
}

function wait(milliseconds: number) {
  return new Promise<void>((resolve) => setTimeout(resolve, milliseconds));
}

async function fetchDiscordGuilds(accessToken: string) {
  return fetch(`${DISCORD_API_BASE_URL}/users/@me/guilds`, {
    headers: {
      Authorization: `Bearer ${accessToken}`,
    },
    cache: "no-store",
  });
}

async function fetchManagedDiscordGuilds(accessToken: string, key: string) {
  let response = await fetchDiscordGuilds(accessToken);

  if (response.status === 429) {
    const retryAfterSeconds = await getRetryAfterSeconds(response);
    if (retryAfterSeconds * 1000 > MAX_RATE_LIMIT_RETRY_DELAY_MS) {
      rateLimitCooldowns.set(key, Date.now() + retryAfterSeconds * 1000);
      throw new DiscordGuildFetchError(429, true, Math.ceil(retryAfterSeconds));
    }
    await wait(Math.ceil(retryAfterSeconds * 1000));
    response = await fetchDiscordGuilds(accessToken);
  }

  if (!response.ok) {
    const rateLimited = response.status === 429;
    console.warn(`Discord guild lookup failed with HTTP ${response.status}${rateLimited ? " after one retry" : ""}.`);
    const retryAfterSeconds = rateLimited ? await getRetryAfterSeconds(response) : 1;
    if (rateLimited) rateLimitCooldowns.set(key, Date.now() + retryAfterSeconds * 1000);
    throw new DiscordGuildFetchError(response.status, rateLimited, Math.ceil(retryAfterSeconds));
  }

  const guilds = (await response.json()) as DiscordGuildResponse[];

  return guilds
    .filter((guild) => guild.owner || hasAdministratorPermission(guild))
    .map<ManagedDiscordGuild>((guild) => ({
      id: guild.id,
      name: guild.name,
      icon: guild.icon,
      isOwner: Boolean(guild.owner),
    }));
}

/** Deduplicates concurrent lookups in this process without persisting credentials. */
export function getManagedDiscordGuilds(discordUserId: string, accessToken: string) {
  const tokenFingerprint = createHash("sha256").update(accessToken).digest("hex");
  const key = `${discordUserId}:${tokenFingerprint}`;
  const now = Date.now();
  for (const [cooldownKey, until] of rateLimitCooldowns) {
    if (until <= now) rateLimitCooldowns.delete(cooldownKey);
  }
  const cooldownUntil = rateLimitCooldowns.get(key);
  if (cooldownUntil && cooldownUntil > now) {
    return Promise.reject(new DiscordGuildFetchError(429, true, Math.ceil((cooldownUntil - now) / 1000)));
  }
  rateLimitCooldowns.delete(key);
  const existing = inFlightGuildLookups.get(key);
  if (existing) return existing;

  const lookup = fetchManagedDiscordGuilds(accessToken, key).finally(() => {
    if (inFlightGuildLookups.get(key) === lookup) inFlightGuildLookups.delete(key);
  });
  inFlightGuildLookups.set(key, lookup);
  return lookup;
}

/**
 * Caches only the sanitized guild list, never the OAuth access token. The
 * cache key is scoped to the Discord user, so one user's memberships cannot
 * be returned to another user. The access token remains a request-local
 * closure and is used only when a cache miss needs a fresh Discord request.
 */
export async function getCachedManagedDiscordGuilds(discordUserId: string, accessToken: string) {
  const getCachedGuilds = unstable_cache(
    async () => getManagedDiscordGuilds(discordUserId, accessToken),
    ["managed-discord-guilds", discordUserId],
    {
      revalidate: MANAGED_GUILDS_CACHE_REVALIDATE_SECONDS,
      tags: [`managed-discord-guilds:${discordUserId}`],
    },
  );

  return getCachedGuilds();
}
