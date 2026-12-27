import { createFileRoute } from "@tanstack/react-router";
import { lazyPage } from "../layout/page-loading";

const NotificationsPage = lazyPage(() => import("../features/tasks/NotificationsPage").then((module) => module.NotificationsPage));

export const Route = createFileRoute("/notifications")({
  staticData: { title: "个人通知" },
  component: NotificationsPage,
});
