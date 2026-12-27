import { createFileRoute } from "@tanstack/react-router";
import { navigationRoutes } from "../layout/navigation-routes";
import { lazyPage } from "../layout/page-loading";

const BatchAccountsPage = lazyPage(() => import("../features/people/BatchAccountsPage").then((module) => module.BatchAccountsPage));

export const Route = createFileRoute("/people/batch-accounts")({
  staticData: { access: "admin", title: "批量开户", parent: navigationRoutes.people },
  component: BatchAccountsPage,
});
