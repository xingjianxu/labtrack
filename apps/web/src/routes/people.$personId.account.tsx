import { createFileRoute } from "@tanstack/react-router";
import { recordParams } from "../lib/route-meta";
import { navigationRoutes } from "../layout/navigation-routes";
import { lazyPage } from "../layout/page-loading";

const AccountPage = lazyPage(() => import("../features/security/AccountSecurity").then((module) => module.AccountPage));

export const Route = createFileRoute("/people/$personId/account")({
  caseSensitive: false,
  params: { parse: recordParams },
  staticData: { access: "admin", title: "账号管理", parent: navigationRoutes.people },
  component: Page,
});

function Page() {
  const { personId } = Route.useParams();
  return <AccountPage key={personId} personId={personId} />;
}
