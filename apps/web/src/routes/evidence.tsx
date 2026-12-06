import { createFileRoute } from "@tanstack/react-router";
import { EvidencePage } from "../features/results/EvidencePage";
import { navigationRoutes, personalHomeRoute } from "../layout/navigation-routes";

export const Route = createFileRoute("/evidence")({
  staticData: {
    access: "departed",
    title: navigationRoutes.evidence,
    parent: (session) => personalHomeRoute(session.effective.personId),
  },
  component: EvidencePage,
});
