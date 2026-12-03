import { createFileRoute } from "@tanstack/react-router";
import { DirectionsPage } from "../features/people/DirectionsPage";
import { recordParams } from "../lib/route-meta";
import { navigationRoutes } from "../layout/navigation-routes";

export const Route = createFileRoute("/directions/$directionId")({
  caseSensitive: false,
  params: { parse: recordParams },
  staticData: { title: "方向详情", parent: navigationRoutes.directions },
  component: Page,
});

function Page() {
  const { directionId } = Route.useParams();
  return <DirectionsPage key={directionId} directionId={directionId} />;
}
