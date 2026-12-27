import { createFileRoute } from "@tanstack/react-router";
import { useSession } from "../features/auth/session";
import { lazyPage } from "../layout/page-loading";

const OwnPasswordPage = lazyPage(() => import("../features/security/AccountSecurity").then((module) => module.OwnPasswordPage));

export const Route = createFileRoute("/change-password")({
  staticData: { access: "change-password" },
  component: RequiredPassword,
});

function RequiredPassword() {
  const { session } = useSession();
  return <OwnPasswordPage key={session?.real.accountId} required />;
}
