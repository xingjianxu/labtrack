import { createFileRoute } from "@tanstack/react-router";
import { resultParent, recordParams } from "../lib/route-meta";
import { navigationRoutes } from "../layout/navigation-routes";
import { lazyPage } from "../layout/page-loading";

const PublicationDetailPage = lazyPage(() => import("../features/results/PublicationsPage").then((module) => module.PublicationDetailPage));

export const Route = createFileRoute("/publications/$publicationId")({
  caseSensitive: false,
  params: { parse: recordParams },
  staticData: { access: "departed", title: "论文详情", parent: resultParent(navigationRoutes.publications) },
  component: Page,
});

function Page() {
  const { publicationId } = Route.useParams();
  return <PublicationDetailPage key={publicationId} publicationId={publicationId} />;
}
