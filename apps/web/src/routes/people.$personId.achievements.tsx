import { createFileRoute } from "@tanstack/react-router";
import { recordParams } from "../lib/route-meta";
import { lazyPage } from "../layout/page-loading";

const AcademicHomepagePage = lazyPage(() => import("../features/results/AcademicHomepagePage").then((module) => module.AcademicHomepagePage));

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
