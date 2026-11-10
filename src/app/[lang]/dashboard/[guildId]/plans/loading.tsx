import { DashboardContentSkeleton } from "@/components/dashboard/dashboard-skeleton";
import { getLoadingLocale } from "@/components/dashboard/loading-locale";

export default async function GuildPlansLoading() {
  return <DashboardContentSkeleton kind="plans" language={await getLoadingLocale()} />;
}
