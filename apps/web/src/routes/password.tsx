import { createFileRoute } from "@tanstack/react-router";
import { OwnPasswordPage } from "../features/security/AccountSecurity";

export const Route = createFileRoute("/password")({
  staticData: { access: "own", title: "修改密码" },
  component: () => <OwnPasswordPage />,
});
