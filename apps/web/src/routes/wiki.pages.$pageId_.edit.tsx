import { createFileRoute } from "@tanstack/react-router";
import { WikiPage } from "../features/wiki/WikiPage";
import { recordParams } from "../lib/route-meta";
import { navigationRoutes } from "../layout/navigation-routes";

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
