import { createFileRoute } from "@tanstack/react-router";
import { AuditPage } from "../features/security/AuditPage";
import { navigationRoutes } from "../layout/navigation-routes";

export const Route = createFileRoute("/audit")({
  staticData: { access: "admin", title: navigationRoutes.audit },
  component: AuditPage,
});
