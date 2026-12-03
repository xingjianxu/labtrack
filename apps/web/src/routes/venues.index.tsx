import { createFileRoute } from "@tanstack/react-router";
import { VenuesPage } from "../features/results/VenuesPage";
import { navigationRoutes } from "../layout/navigation-routes";

export const Route = createFileRoute("/venues/")({
  staticData: { title: navigationRoutes.venues },
  component: VenuesPage,
});
