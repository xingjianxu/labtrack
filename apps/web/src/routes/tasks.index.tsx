import { createFileRoute } from "@tanstack/react-router";
import { parseTaskSearch } from "../features/tasks/task-search";
import { navigationRoutes } from "../layout/navigation-routes";
import { lazyPage } from "../layout/page-loading";

const TasksPage = lazyPage(() => import("../features/tasks/TasksPage").then((module) => module.TasksPage));

export const Route = createFileRoute("/tasks/")({
  staticData: { title: navigationRoutes.tasks },
  validateSearch: parseTaskSearch,
  component: TasksRoute,
});

function TasksRoute() {
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  return <TasksPage search={search} updateSearch={(next) => void navigate({ search: next, replace: true, state: true })} />;
}
