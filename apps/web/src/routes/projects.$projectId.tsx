import { createFileRoute } from "@tanstack/react-router";
import { recordParams } from "../lib/route-meta";
import { navigationRoutes } from "../layout/navigation-routes";
import { lazyPage } from "../layout/page-loading";

const ProjectDetailPage = lazyPage(() => import("../features/results/ProjectsPage").then((module) => module.ProjectDetailPage));

export const Route = createFileRoute("/projects/$projectId")({
  caseSensitive: false,
  params: { parse: recordParams },
  staticData: { title: "项目详情", parent: navigationRoutes.projects },
  component: Page,
});

function Page() {
  const { projectId } = Route.useParams();
  return <ProjectDetailPage key={projectId} projectId={projectId} />;
}
