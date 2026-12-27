import { createFileRoute } from "@tanstack/react-router";
import { lazyPage } from "../layout/page-loading";

const OwnPasswordPage = lazyPage(() => import("../features/security/AccountSecurity").then((module) => module.OwnPasswordPage));

export const Route = createFileRoute("/password")({
  staticData: { access: "own", title: "修改密码" },
  component: () => <OwnPasswordPage />,
});
