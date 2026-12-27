import { createFileRoute } from "@tanstack/react-router";
import { navigationRoutes, personalHomeRoute } from "../layout/navigation-routes";
import { lazyPage } from "../layout/page-loading";

const EvidencePage = lazyPage(() => import("../features/results/EvidencePage").then((module) => module.EvidencePage));

export const Route = createFileRoute("/evidence")({
  staticData: {
    access: "departed",
    title: navigationRoutes.evidence,
    parent: (session) => personalHomeRoute(session.effective.personId),
  },
  component: EvidencePage,
});
