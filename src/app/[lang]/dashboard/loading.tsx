import { DashboardSkeleton } from "@/components/dashboard/dashboard-skeleton";
import { getLoadingLocale } from "@/components/dashboard/loading-locale";

export default async function DashboardLoading() {
  return <DashboardSkeleton kind="servers" language={await getLoadingLocale()} />;
}
