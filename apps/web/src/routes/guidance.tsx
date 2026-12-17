import { createFileRoute } from "@tanstack/react-router";
import { GuidancePage } from "../features/guidance/GuidanceThread";
import { isJournalDate } from "../features/journals/queries";
import { navigationRoutes } from "../layout/navigation-routes";

function optionalId(value: unknown) {
  return typeof value === "string" && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value)
    ? value.toLowerCase()
    : undefined;
}

export const Route = createFileRoute("/guidance")({
  staticData: { access: "guidance", title: navigationRoutes.guidance },
  validateSearch(search: Record<string, unknown>) {
    const { compose } = search;
    return {
      id: optionalId(search.id),
      studentId: optionalId(search.studentId),
      taskId: optionalId(search.taskId),
      journalDate: isJournalDate(search.journalDate) ? search.journalDate : undefined,
      compose: compose === "1" || compose === 1 || compose === true ? 1 as const : undefined,
    };
  },
  component: GuidanceRoute,
});

function GuidanceRoute() {
  const { compose, ...search } = Route.useSearch();
  return <GuidancePage {...search} compose={compose === 1} />;
}
