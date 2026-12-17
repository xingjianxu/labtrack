import { createFileRoute } from "@tanstack/react-router";
import { TopicsPage } from "../features/topics/TopicsPage";
import { navigationRoutes } from "../layout/navigation-routes";

export const Route = createFileRoute("/topics/")({
  staticData: { access: "topics", title: navigationRoutes.topics },
  component: TopicsPage,
});
