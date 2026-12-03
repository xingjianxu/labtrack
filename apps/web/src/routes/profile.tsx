import { createFileRoute } from "@tanstack/react-router";
import { MyProfilePage } from "../features/people/MyProfilePage";
import { profile } from "../lib/route-meta";

export const Route = createFileRoute("/profile")({
  staticData: { access: "departed", title: profile.label },
  component: MyProfilePage,
});
