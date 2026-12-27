import { createFileRoute } from "@tanstack/react-router";
import { profile } from "../lib/route-meta";
import { lazyPage } from "../layout/page-loading";

const MyProfilePage = lazyPage(() => import("../features/people/MyProfilePage").then((module) => module.MyProfilePage));

export const Route = createFileRoute("/profile")({
  staticData: { access: "departed", title: profile.label },
  component: MyProfilePage,
});
