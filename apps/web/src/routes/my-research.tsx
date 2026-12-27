import { createFileRoute } from "@tanstack/react-router";
import { navigationRoutes } from "../layout/navigation-routes";
import { lazyPage } from "../layout/page-loading";

const MyResearchPage = lazyPage(() => import("../features/research/MyResearchPage").then((module) => module.MyResearchPage));

export const Route = createFileRoute("/my-research")({
  staticData: { access: "my-research", title: navigationRoutes.myResearch },
  component: MyResearchPage,
});
