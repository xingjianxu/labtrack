import { createFileRoute } from "@tanstack/react-router";
import { ReportPage } from "../features/reports/ReportPage";
import { navigationRoutes } from "../layout/navigation-routes";

export const Route = createFileRoute("/reports/$studentId/$weekStart")({
  staticData: { access: "reports", title: "周报详情", parent: navigationRoutes.reports },
  validateSearch(search: Record<string, unknown>) {
    const version = Number(search.version);
    return { version: Number.isSafeInteger(version) && version > 0 ? version : undefined };
  },
  component: Page,
});

function Page() {
  const { studentId, weekStart } = Route.useParams();
  const { version } = Route.useSearch();
  return <ReportPage studentId={studentId} weekStart={weekStart} version={version} />;
}
