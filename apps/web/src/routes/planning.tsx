import { createFileRoute } from "@tanstack/react-router";
import { PlanningPage } from "../features/planning/WeekPlan";
import { planWeek } from "../features/planning/queries";
import { navigationRoutes } from "../layout/navigation-routes";

export const Route = createFileRoute("/planning")({
  staticData: { access: "planning", title: navigationRoutes.planning },
  validateSearch(search: Record<string, unknown>): { studentId?: string; weekStart?: string } {
    const { studentId, weekStart } = search;
    return {
      studentId: typeof studentId === "string" &&
        /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(studentId)
        ? studentId.toLowerCase()
        : undefined,
      weekStart: planWeek(weekStart),
    };
  },
  component: PlanningRoute,
});

function PlanningRoute() {
  const { studentId, weekStart } = Route.useSearch();
  return <PlanningPage studentId={studentId} weekStart={weekStart} />;
}
