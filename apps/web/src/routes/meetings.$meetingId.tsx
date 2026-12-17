import { createFileRoute } from "@tanstack/react-router";
import { MeetingDetailPage } from "../features/meetings/MeetingDetailPage";
import { recordParams } from "../lib/route-meta";
import { navigationRoutes } from "../layout/navigation-routes";

export const Route = createFileRoute("/meetings/$meetingId")({
  caseSensitive: false,
  params: { parse: recordParams },
  validateSearch(search: Record<string, unknown>) {
    const agendaStudentId = typeof search.agendaStudentId === "string" ? search.agendaStudentId.toLowerCase() : "";
    return { agendaStudentId: recordParams({ agendaStudentId }) ? agendaStudentId : undefined };
  },
  staticData: { title: "组会详情", parent: navigationRoutes.meetings },
  component: Page,
});

function Page() {
  const { meetingId } = Route.useParams();
  const { agendaStudentId } = Route.useSearch();
  return <MeetingDetailPage key={`${meetingId}:${agendaStudentId ?? ""}`} meetingId={meetingId} agendaStudentId={agendaStudentId} />;
}
