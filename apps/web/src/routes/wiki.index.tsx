import { createFileRoute } from "@tanstack/react-router";
import { WikiEmptyState } from "../features/wiki/WikiDirectory";
import { navigationRoutes } from "../layout/navigation-routes";

export const Route = createFileRoute("/wiki/")({
  staticData: { title: navigationRoutes.wiki },
  component: WikiEmptyState,
});
