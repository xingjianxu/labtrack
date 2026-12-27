import { createFileRoute } from "@tanstack/react-router";
import { reportReview, reportWeek } from "../features/reports/queries";
import { navigationRoutes } from "../layout/navigation-routes";
import { lazyPage } from "../layout/page-loading";

const ReportsPage = lazyPage(() => import("../features/reports/ReportsPage").then((module) => module.ReportsPage));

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
