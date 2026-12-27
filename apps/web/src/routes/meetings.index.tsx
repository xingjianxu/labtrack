import { createFileRoute } from "@tanstack/react-router";
import { navigationRoutes } from "../layout/navigation-routes";
import { recordParams } from "../lib/route-meta";
import { lazyPage } from "../layout/page-loading";

const MeetingsPage = lazyPage(() => import("../features/meetings/MeetingsPage").then((module) => module.MeetingsPage));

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
