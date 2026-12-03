import { createFileRoute } from "@tanstack/react-router";
import { WikiWorkspace } from "../features/wiki/WikiWorkspace";
import { WikiEmptyState } from "../features/wiki/WikiDirectory";
import { navigationRoutes } from "../layout/navigation-routes";

export const Route = createFileRoute("/wiki")({
  staticData: { title: navigationRoutes.wiki, flushContent: true },
  component: WikiWorkspace,
  notFoundComponent: WikiEmptyState,
});
