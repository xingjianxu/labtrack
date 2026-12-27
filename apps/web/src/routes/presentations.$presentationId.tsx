import { createFileRoute } from "@tanstack/react-router";
import { recordParams } from "../lib/route-meta";
import { navigationRoutes } from "../layout/navigation-routes";
import { lazyPage } from "../layout/page-loading";

const PresentationDetailPage = lazyPage(() => import("../features/meetings/PresentationDetailPage").then((module) => module.PresentationDetailPage));

export const Route = createFileRoute("/presentations/$presentationId")({
  caseSensitive: false,
  params: { parse: recordParams },
  staticData: { title: "汇报材料", parent: navigationRoutes.meetings },
  component: Page,
});

function Page() {
  const { presentationId } = Route.useParams();
  return <PresentationDetailPage key={presentationId} presentationId={presentationId} />;
}
