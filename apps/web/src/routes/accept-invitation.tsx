import { createFileRoute } from "@tanstack/react-router";
import { SetPasswordPage } from "../features/auth/SetPasswordPage";

export const Route = createFileRoute("/accept-invitation")({
  staticData: { access: "setup" },
  component: () => <SetPasswordPage invitation />,
});
