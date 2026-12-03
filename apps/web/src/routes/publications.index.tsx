import { createFileRoute } from "@tanstack/react-router";
import { PublicationsPage } from "../features/results/PublicationsPage";
import { navigationRoutes } from "../layout/navigation-routes";

export const Route = createFileRoute("/publications/")({
  staticData: { title: navigationRoutes.publications },
  component: PublicationsPage,
});
