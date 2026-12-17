import { createFileRoute } from "@tanstack/react-router";
import { MyResearchPage } from "../features/research/MyResearchPage";
import { navigationRoutes } from "../layout/navigation-routes";

export const Route = createFileRoute("/my-research")({
  staticData: { access: "my-research", title: navigationRoutes.myResearch },
  component: MyResearchPage,
});
