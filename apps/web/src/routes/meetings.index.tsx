import { createFileRoute } from "@tanstack/react-router";
import { MeetingsPage } from "../features/meetings/MeetingsPage";
import { navigationRoutes } from "../layout/navigation-routes";
import { recordParams } from "../lib/route-meta";

export const Route = createFileRoute("/meetings/")({
  staticData: { title: navigationRoutes.meetings },
  validateSearch(search: Record<string, unknown>) {
    const agendaStudentId = typeof search.agendaStudentId === "string" ? search.agendaStudentId.toLowerCase() : "";
    return { agendaStudentId: recordParams({ agendaStudentId }) ? agendaStudentId : undefined };
  },
  component: Page,
});

function Page() {
  const { agendaStudentId } = Route.useSearch();
  return <MeetingsPage key={agendaStudentId ?? "meetings"} agendaStudentId={agendaStudentId} />;
}
