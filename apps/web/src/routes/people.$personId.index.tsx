import { createFileRoute } from "@tanstack/react-router";
import { PersonDetailPage } from "../features/people/PersonDetailPage";
import { recordParams } from "../lib/route-meta";
import { navigationRoutes } from "../layout/navigation-routes";

export const Route = createFileRoute("/people/$personId/")({
  caseSensitive: false,
  params: { parse: recordParams },
  staticData: {
    title: "成员档案",
    parent: (session) =>
      session.access === "full" && session.effective.roles.includes("admin")
        ? navigationRoutes.people
        : navigationRoutes.students,
  },
  component: Page,
});

function Page() {
  const { personId } = Route.useParams();
  return <PersonDetailPage key={personId} personId={personId} />;
}
