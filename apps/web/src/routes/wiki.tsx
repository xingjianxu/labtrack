import { createFileRoute } from "@tanstack/react-router";
import { navigationRoutes } from "../layout/navigation-routes";
import { lazyPage } from "../layout/page-loading";

const WikiWorkspace = lazyPage(() => import("../features/wiki/WikiWorkspace").then((module) => module.WikiWorkspace));
const WikiEmptyState = lazyPage(() => import("../features/wiki/WikiDirectory").then((module) => module.WikiEmptyState));

export const Route = createFileRoute("/wiki")({
  staticData: { title: navigationRoutes.wiki, flushContent: true },
  component: WikiWorkspace,
  notFoundComponent: WikiEmptyState,
});
