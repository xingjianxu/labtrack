import { createFileRoute } from "@tanstack/react-router";
import { navigationRoutes } from "../layout/navigation-routes";
import { lazyPage } from "../layout/page-loading";

const TopicsPage = lazyPage(() => import("../features/topics/TopicsPage").then((module) => module.TopicsPage));

export const Route = createFileRoute("/topics/")({
  staticData: { access: "topics", title: navigationRoutes.topics },
  component: TopicsPage,
});
