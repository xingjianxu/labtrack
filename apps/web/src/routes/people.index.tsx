import { createFileRoute } from "@tanstack/react-router";
import { PeoplePage } from "../features/people/PeoplePage";
import { navigationRoutes } from "../layout/navigation-routes";

export const Route = createFileRoute("/people/")({
  staticData: { access: "admin", title: navigationRoutes.people },
  component: PeoplePage,
});
