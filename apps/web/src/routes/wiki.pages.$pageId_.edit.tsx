import { createFileRoute } from "@tanstack/react-router";
import { recordParams } from "../lib/route-meta";
import { navigationRoutes } from "../layout/navigation-routes";
import { lazyPage } from "../layout/page-loading";

const WikiPage = lazyPage(() => import("../features/wiki/WikiPage").then((module) => module.WikiPage));

export const Route = createFileRoute("/wiki/pages/$pageId_/edit")({
  caseSensitive: false,
  params: { parse: recordParams },
  staticData: { title: "编辑页面", parent: navigationRoutes.wiki },
  component: EditPage,
});

function EditPage() {
  const { pageId } = Route.useParams();
  return <WikiPage key={pageId} pageId={pageId} editing />;
}
