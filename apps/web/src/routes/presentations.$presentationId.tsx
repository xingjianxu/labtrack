import { createFileRoute } from "@tanstack/react-router";
import { PresentationDetailPage } from "../features/meetings/PresentationDetailPage";
import { recordParams } from "../lib/route-meta";
import { navigationRoutes } from "../layout/navigation-routes";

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
