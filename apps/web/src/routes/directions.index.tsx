import { createFileRoute } from "@tanstack/react-router";
import { DirectionsPage } from "../features/people/DirectionsPage";
import { navigationRoutes } from "../layout/navigation-routes";

export const Route = createFileRoute("/directions/")({
  staticData: { title: navigationRoutes.directions },
  component: DirectionsPage,
});
