import { createFileRoute } from "@tanstack/react-router";
import { TasksPage } from "../features/tasks/TasksPage";
import { navigationRoutes } from "../layout/navigation-routes";

export const Route = createFileRoute("/tasks/")({
  staticData: { title: navigationRoutes.tasks },
  component: TasksPage,
});
