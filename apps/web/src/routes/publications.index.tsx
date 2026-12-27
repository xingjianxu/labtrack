import { createFileRoute } from "@tanstack/react-router";
import { navigationRoutes } from "../layout/navigation-routes";
import { lazyPage } from "../layout/page-loading";

const PublicationsPage = lazyPage(() => import("../features/results/PublicationsPage").then((module) => module.PublicationsPage));

export const Route = createFileRoute("/publications/")({
  staticData: { title: navigationRoutes.publications },
  component: PublicationsPage,
});
