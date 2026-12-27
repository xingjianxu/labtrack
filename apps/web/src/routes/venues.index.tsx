import { createFileRoute } from "@tanstack/react-router";
import { navigationRoutes } from "../layout/navigation-routes";
import { lazyPage } from "../layout/page-loading";

const VenuesPage = lazyPage(() => import("../features/results/VenuesPage").then((module) => module.VenuesPage));

export const Route = createFileRoute("/venues/")({
  staticData: { title: navigationRoutes.venues },
  component: VenuesPage,
});
