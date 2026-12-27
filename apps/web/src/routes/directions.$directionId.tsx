import { createFileRoute } from "@tanstack/react-router";
import { recordParams } from "../lib/route-meta";
import { navigationRoutes } from "../layout/navigation-routes";
import { lazyPage } from "../layout/page-loading";

const DirectionsPage = lazyPage(() => import("../features/people/DirectionsPage").then((module) => module.DirectionsPage));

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
