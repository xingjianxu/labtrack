import { createFileRoute } from "@tanstack/react-router";
import { navigationRoutes } from "../layout/navigation-routes";
import { lazyPage } from "../layout/page-loading";

const AuditPage = lazyPage(() => import("../features/security/AuditPage").then((module) => module.AuditPage));

export const Route = createFileRoute("/audit")({
  staticData: { access: "admin", title: navigationRoutes.audit },
  component: AuditPage,
});
