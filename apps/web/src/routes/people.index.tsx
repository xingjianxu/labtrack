import { createFileRoute } from "@tanstack/react-router";
import { navigationRoutes } from "../layout/navigation-routes";
import { lazyPage } from "../layout/page-loading";

const PeoplePage = lazyPage(() => import("../features/people/PeoplePage").then((module) => module.PeoplePage));

export const Route = createFileRoute("/people/")({
  staticData: { access: "admin", title: navigationRoutes.people },
  component: PeoplePage,
});
