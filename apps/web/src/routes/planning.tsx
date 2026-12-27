import { createFileRoute } from "@tanstack/react-router";
import { planWeek } from "../features/planning/queries";
import { navigationRoutes } from "../layout/navigation-routes";
import { lazyPage } from "../layout/page-loading";

const PlanningPage = lazyPage(() => import("../features/planning/WeekPlan").then((module) => module.PlanningPage));

function optionalId(value: unknown) {
  if (typeof value === "string" && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value)) {
    return value.toLowerCase();
  }
}

export const Route = createFileRoute("/planning")({
  staticData: { access: "planning", title: navigationRoutes.planning },
  validateSearch(search: Record<string, unknown>) {
    return {
      studentId: optionalId(search.studentId),
      weekStart: planWeek(search.weekStart),
      itemId: optionalId(search.itemId),
    };
  },
  component: PlanningRoute,
});

function PlanningRoute() {
  return <PlanningPage {...Route.useSearch()} />;
}
