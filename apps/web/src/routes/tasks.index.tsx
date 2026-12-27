import { createFileRoute } from "@tanstack/react-router";
import { navigationRoutes } from "../layout/navigation-routes";
import { lazyPage } from "../layout/page-loading";

const TasksPage = lazyPage(() => import("../features/tasks/TasksPage").then((module) => module.TasksPage));

export const Route = createFileRoute("/tasks/")({
  staticData: { title: navigationRoutes.tasks },
  component: TasksPage,
});
