import { createFileRoute } from "@tanstack/react-router";
import { BatchAccountsPage } from "../features/people/BatchAccountsPage";
import { navigationRoutes } from "../layout/navigation-routes";

export const Route = createFileRoute("/people/batch-accounts")({
  staticData: { access: "admin", title: "批量开户", parent: navigationRoutes.people },
  component: BatchAccountsPage,
});
