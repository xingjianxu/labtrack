import { createFileRoute } from "@tanstack/react-router";
import { recordParams } from "../lib/route-meta";
import { navigationRoutes } from "../layout/navigation-routes";
import { canBrowseTasks } from "../features/tasks/TaskFields";
import { lazyPage } from "../layout/page-loading";

const TaskDetailPage = lazyPage(() => import("../features/tasks/TaskDetailPage").then((module) => module.TaskDetailPage));

export const Route = createFileRoute("/tasks/$taskId")({
  caseSensitive: false,
  params: { parse: recordParams },
  staticData: { title: "任务详情", parent: session => canBrowseTasks(session.effective) ? navigationRoutes.tasks : undefined },
  component: Page,
});

function Page() {
  const { taskId } = Route.useParams();
  return <TaskDetailPage key={taskId} taskId={taskId} />;
}
