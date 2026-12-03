import { createFileRoute } from "@tanstack/react-router";
import { NotificationsPage } from "../features/tasks/NotificationsPage";

export const Route = createFileRoute("/notifications")({
  staticData: { title: "个人通知" },
  component: NotificationsPage,
});
