import { createFileRoute } from "@tanstack/react-router";
import { MeetingsPage } from "../features/meetings/MeetingsPage";
import { navigationRoutes } from "../layout/navigation-routes";

export const Route = createFileRoute("/meetings/")({
  staticData: { title: navigationRoutes.meetings },
  component: MeetingsPage,
});
