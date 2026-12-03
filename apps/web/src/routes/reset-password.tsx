import { createFileRoute } from "@tanstack/react-router";
import { SetPasswordPage } from "../features/auth/SetPasswordPage";

export const Route = createFileRoute("/reset-password")({
  staticData: { access: "setup" },
  component: () => <SetPasswordPage reset />,
});
