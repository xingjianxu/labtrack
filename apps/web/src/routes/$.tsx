import { createFileRoute } from "@tanstack/react-router";
import { UnknownPage } from "../layout/page-loading";

export const Route = createFileRoute("/$")({
  staticData: { access: "unknown", title: "找不到页面" },
  component: UnknownPage,
});
