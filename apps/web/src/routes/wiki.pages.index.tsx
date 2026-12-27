import { createFileRoute } from "@tanstack/react-router";
import { navigationRoutes } from "../layout/navigation-routes";
import { lazyPage } from "../layout/page-loading";

const WikiEmptyState = lazyPage(() => import("../features/wiki/WikiDirectory").then((module) => module.WikiEmptyState));

export const Route = createFileRoute("/wiki/pages/")({
  staticData: { title: navigationRoutes.wiki },
  component: WikiEmptyState,
});
