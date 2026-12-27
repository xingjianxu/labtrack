import { createFileRoute } from "@tanstack/react-router";
import { navigationRoutes } from "../layout/navigation-routes";
import { lazyPage } from "../layout/page-loading";

const ProjectsPage = lazyPage(() => import("../features/results/ProjectsPage").then((module) => module.ProjectsPage));

export const Route = createFileRoute("/projects/")({
  staticData: { title: navigationRoutes.projects },
  component: ProjectsPage,
});
