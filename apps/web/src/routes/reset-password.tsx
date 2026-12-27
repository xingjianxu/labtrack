import { createFileRoute } from "@tanstack/react-router";
import { lazyPage } from "../layout/page-loading";

const SetPasswordPage = lazyPage(() => import("../features/auth/SetPasswordPage").then((module) => module.SetPasswordPage));

export const Route = createFileRoute("/reset-password")({
  staticData: { access: "setup" },
  component: () => <SetPasswordPage reset />,
});
