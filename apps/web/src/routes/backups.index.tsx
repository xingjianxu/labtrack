import { createFileRoute } from "@tanstack/react-router";
import { BackupsPage } from "../features/backups/BackupsPage";
import { navigationRoutes } from "../layout/navigation-routes";

export const Route = createFileRoute("/backups/")({
  staticData: { access: "backup", title: navigationRoutes.backups },
  component: BackupsPage,
});
