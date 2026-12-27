import { createFileRoute } from "@tanstack/react-router";
import { lazyPage } from "../layout/page-loading";

const SetPasswordPage = lazyPage(() => import("../features/auth/SetPasswordPage").then((module) => module.SetPasswordPage));

export const Route = createFileRoute("/accept-invitation")({
  staticData: { access: "setup" },
  component: () => <SetPasswordPage invitation />,
});
