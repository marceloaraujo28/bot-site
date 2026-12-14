import { DashboardContentSkeleton } from "@/components/dashboard/dashboard-skeleton";
import { getLoadingLocale } from "@/components/dashboard/loading-locale";

export default async function GuildDashboardLoading() {
  return <DashboardContentSkeleton kind="workspace" language={await getLoadingLocale()} />;
}
