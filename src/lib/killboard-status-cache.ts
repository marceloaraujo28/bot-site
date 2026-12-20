import { unstable_cache } from "next/cache";
import { databasePool } from "@/lib/database";

const REGIONS = ["americas", "europe", "asia"] as const;

type CollectorStatusRow = {
  region: (typeof REGIONS)[number];
  lastSuccessAt: Date | null;
  latestEventOccurredAt: Date | null;
  unavailableSince: Date | null;
};

// Only global collector state is cached. Callers must authorize the guild first.
export const getCachedKillboardStatus = unstable_cache(async () => {
  const result = await databasePool.query<CollectorStatusRow>(
    `SELECT region, "lastSuccessAt", "latestEventOccurredAt", "unavailableSince"
     FROM "KillboardCollectorState" WHERE region = ANY($1::text[])`,
    [REGIONS],
  );
  const rows = new Map(result.rows.map((row) => [row.region, row]));
  return {
    observedAt: new Date().toISOString(),
    regions: REGIONS.map((region) => {
      const row = rows.get(region);
      return {
        region,
        lastSuccessAt: row?.lastSuccessAt?.toISOString() ?? null,
        latestEventOccurredAt: row?.latestEventOccurredAt?.toISOString() ?? null,
        unavailableSince: row?.unavailableSince?.toISOString() ?? null,
      };
    }),
  };
}, ["killboard-collector-status-v1"], { revalidate: 900 });
