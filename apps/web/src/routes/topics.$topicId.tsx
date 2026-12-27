import { createFileRoute } from "@tanstack/react-router";
import { navigationRoutes } from "../layout/navigation-routes";
import { recordParams } from "../lib/route-meta";
import { lazyPage } from "../layout/page-loading";

const TopicDetailPage = lazyPage(() => import("../features/topics/TopicDetailPage").then((module) => module.TopicDetailPage));

export const Route = createFileRoute("/topics/$topicId")({
  caseSensitive: false,
  params: { parse: recordParams },
  staticData: { access: "topics", title: "课题详情", parent: navigationRoutes.topics },
  component: Page,
});

function Page() {
  const { topicId } = Route.useParams();
  return <TopicDetailPage key={topicId} topicId={topicId} />;
}
