import { createFileRoute } from "@tanstack/react-router";
import { VenueDetailPage } from "../features/results/VenuesPage";
import { recordParams } from "../lib/route-meta";
import { navigationRoutes } from "../layout/navigation-routes";

export const Route = createFileRoute("/venues/$venueId")({
  caseSensitive: false,
  params: { parse: recordParams },
  staticData: { title: "刊物详情", parent: navigationRoutes.venues },
  component: Page,
});

function Page() {
  const { venueId } = Route.useParams();
  return <VenueDetailPage key={venueId} venueId={venueId} />;
}
