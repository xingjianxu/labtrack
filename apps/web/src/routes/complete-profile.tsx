import { createFileRoute } from "@tanstack/react-router";
import { lazyPage } from "../layout/page-loading";

const CompleteProfilePage = lazyPage(() => import("../features/auth/CompleteProfilePage").then((module) => module.CompleteProfilePage));

export const Route = createFileRoute("/complete-profile")({
  staticData: { access: "complete-profile" },
  component: CompleteProfilePage,
});
