import { createFileRoute } from "@tanstack/react-router";
import { WikiPage } from "../features/wiki/WikiPage";
import { recordParams } from "../lib/route-meta";
import { navigationRoutes } from "../layout/navigation-routes";

export const Route = createFileRoute("/wiki/pages/$pageId")({
  caseSensitive: false,
  params: { parse: recordParams },
  staticData: { title: "页面详情", parent: navigationRoutes.wiki },
  component: Page,
});

function Page() {
  const { pageId } = Route.useParams();
  return <WikiPage key={pageId} pageId={pageId} />;
}
