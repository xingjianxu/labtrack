import { createFileRoute } from "@tanstack/react-router";
import { EvidencePage } from "../features/results/EvidencePage";
import { navigationRoutes } from "../layout/navigation-routes";

export const Route = createFileRoute("/evidence")({
  staticData: { access: "departed", title: navigationRoutes.evidence },
  component: EvidencePage,
});
