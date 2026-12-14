import { databasePool } from "./database";

export async function getConfiguredGuildIds(discordGuildIds: string[]) {
  if (discordGuildIds.length === 0) return new Set<string>();

  const result = await databasePool.query<{ guildID: string }>(
    `SELECT g."guildID" FROM "Guilds" g
     WHERE g."guildID" = ANY($1::text[])
       AND (g."newEventChannelID" IS NOT NULL OR EXISTS (
         SELECT 1 FROM "KillboardChannel" k
         WHERE k."discordGuildId" = g."guildID" AND k."active" = true
       ))`,
    [discordGuildIds]
  );

  return new Set(result.rows.map((guild) => guild.guildID));
}
