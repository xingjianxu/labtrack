import { createFileRoute } from "@tanstack/react-router";
import { ProjectsPage } from "../features/results/ProjectsPage";
import { navigationRoutes } from "../layout/navigation-routes";

export const Route = createFileRoute("/projects/")({
  staticData: { title: navigationRoutes.projects },
  component: ProjectsPage,
});
