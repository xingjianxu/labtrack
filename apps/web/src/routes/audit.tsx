import { createFileRoute } from "@tanstack/react-router";
import { AuditPage } from "../features/security/AuditPage";

export const Route = createFileRoute("/audit")({
  staticData: { access: "admin", title: "登录与操作日志" },
  component: AuditPage,
});
