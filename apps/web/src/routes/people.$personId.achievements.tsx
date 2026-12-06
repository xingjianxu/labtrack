import { createFileRoute } from "@tanstack/react-router";
import { AcademicHomepagePage } from "../features/results/AcademicHomepagePage";
import { recordParams } from "../lib/route-meta";

export const Route = createFileRoute("/people/$personId/achievements")({
  caseSensitive: false,
  params: { parse: recordParams },
  staticData: { access: "departed", title: "个人学术成果" },
  component: Page,
});

function Page() {
  const { personId } = Route.useParams();
  return <AcademicHomepagePage key={personId} personId={personId} />;
}
