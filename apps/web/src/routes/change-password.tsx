import { createFileRoute } from "@tanstack/react-router";
import { OwnPasswordPage } from "../features/security/AccountSecurity";
import { useSession } from "../features/auth/session";

export const Route = createFileRoute("/change-password")({
  staticData: { access: "change-password" },
  component: RequiredPassword,
});

function RequiredPassword() {
  const { session } = useSession();
  return <OwnPasswordPage key={session?.real.accountId} required />;
}
