import { createFileRoute } from "@tanstack/react-router";
import { MeetingDetailPage } from "../features/meetings/MeetingDetailPage";
import { recordParams } from "../lib/route-meta";
import { navigationRoutes } from "../layout/navigation-routes";

export const Route = createFileRoute("/meetings/$meetingId")({
  caseSensitive: false,
  params: { parse: recordParams },
  staticData: { title: "组会详情", parent: navigationRoutes.meetings },
  component: Page,
});

function Page() {
  const { meetingId } = Route.useParams();
  return <MeetingDetailPage key={meetingId} meetingId={meetingId} />;
}
