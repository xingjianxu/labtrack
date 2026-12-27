import { createFileRoute } from "@tanstack/react-router";
import { recordParams } from "../lib/route-meta";
import { navigationRoutes } from "../layout/navigation-routes";
import { lazyPage } from "../layout/page-loading";

const WikiPage = lazyPage(() => import("../features/wiki/WikiPage").then((module) => module.WikiPage));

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
