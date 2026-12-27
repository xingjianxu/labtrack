import { createFileRoute } from "@tanstack/react-router";
import { TasksPage, parseTaskSearch } from "../features/tasks/TasksPage";
import { navigationRoutes } from "../layout/navigation-routes";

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
