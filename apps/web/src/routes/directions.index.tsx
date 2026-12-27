import { createFileRoute } from "@tanstack/react-router";
import { navigationRoutes } from "../layout/navigation-routes";
import { lazyPage } from "../layout/page-loading";

const DirectionsPage = lazyPage(() => import("../features/people/DirectionsPage").then((module) => module.DirectionsPage));

export const Route = createFileRoute("/directions/")({
  staticData: { title: navigationRoutes.directions },
  component: DirectionsPage,
});
