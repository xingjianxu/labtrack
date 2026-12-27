import { createFileRoute } from "@tanstack/react-router";
import { reportReview } from "../features/reports/queries";
import { navigationRoutes } from "../layout/navigation-routes";
import { lazyPage } from "../layout/page-loading";

const ReportPage = lazyPage(() => import("../features/reports/ReportPage").then((module) => module.ReportPage));

export const Route = createFileRoute("/reports/$studentId/$weekStart")({
  staticData: { access: "reports", title: "周报详情", parent: navigationRoutes.reports },
  validateSearch(search: Record<string, unknown>) {
    const version = Number(search.version);
    return {
      version: Number.isSafeInteger(version) && version > 0 ? version : undefined,
      review: reportReview(search.review),
    };
  },
  component: Page,
});

function Page() {
  const { studentId, weekStart } = Route.useParams();
  const { version, review } = Route.useSearch();
  return <ReportPage studentId={studentId} weekStart={weekStart} version={version} review={review} />;
}
