import { createFileRoute } from "@tanstack/react-router";
import { isJournalDate } from "../features/journals/queries";
import { navigationRoutes } from "../layout/navigation-routes";
import { lazyPage } from "../layout/page-loading";

const JournalsPage = lazyPage(() => import("../features/journals/JournalsPage").then((module) => module.JournalsPage));

export const Route = createFileRoute("/journals")({
  staticData: { access: "journals", title: navigationRoutes.journals },
  validateSearch(search: Record<string, unknown>): { studentId?: string; date?: string } {
    const { studentId, date } = search;
    return {
      studentId: typeof studentId === "string" &&
        /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(studentId)
        ? studentId.toLowerCase()
        : undefined,
      date: isJournalDate(date) ? date : undefined,
    };
  },
  component: JournalRoute,
});

function JournalRoute() {
  const { studentId, date } = Route.useSearch();
  return <JournalsPage studentId={studentId} date={date} />;
}
