import { createFileRoute } from "@tanstack/react-router";
import { MeetingStatsPage } from "../features/meetings/MeetingStatsPage";
import { navigationRoutes } from "../layout/navigation-routes";

export const Route = createFileRoute("/meeting-stats")({
  staticData: { title: navigationRoutes.meetingStats },
  component: MeetingStatsPage,
});
