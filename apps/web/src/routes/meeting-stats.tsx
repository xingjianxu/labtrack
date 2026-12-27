import { createFileRoute } from "@tanstack/react-router";
import { navigationRoutes } from "../layout/navigation-routes";
import { lazyPage } from "../layout/page-loading";

const MeetingStatsPage = lazyPage(() => import("../features/meetings/MeetingStatsPage").then((module) => module.MeetingStatsPage));

export const Route = createFileRoute("/meeting-stats")({
  staticData: { title: navigationRoutes.meetingStats },
  component: MeetingStatsPage,
});
