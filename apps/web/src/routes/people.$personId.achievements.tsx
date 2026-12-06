import { createFileRoute } from "@tanstack/react-router";
import { AcademicHomepagePage } from "../features/results/AcademicHomepagePage";
import { profile, recordParams } from "../lib/route-meta";
import { navigationRoutes } from "../layout/navigation-routes";

export const Route = createFileRoute("/people/$personId/achievements")({
  caseSensitive: false,
  params: { parse: recordParams },
  staticData: {
    access: "departed",
    title: "个人学术成果",
    parent: (session) =>
      session.access === "departed_read_only"
        ? profile
        : session.effective.roles.includes("admin")
          ? navigationRoutes.people
          : navigationRoutes.students,
  },
  component: Page,
});

function Page() {
  const { personId } = Route.useParams();
  return <AcademicHomepagePage key={personId} personId={personId} />;
}
