import { createFileRoute } from "@tanstack/react-router";
import { reportReview, ReportsPage } from "../features/reports/ReportsPage";
import { reportWeek } from "../features/reports/queries";
import { navigationRoutes } from "../layout/navigation-routes";

export const Route = createFileRoute("/reports/")({
  staticData: { access: "reports", title: navigationRoutes.reports },
  validateSearch: (search: Record<string, unknown>) => ({
    weekStart: reportWeek(search.weekStart), review: reportReview(search.review),
  }),
  component: Page,
});

function Page() {
  return <ReportsPage {...Route.useSearch()} />;
}
