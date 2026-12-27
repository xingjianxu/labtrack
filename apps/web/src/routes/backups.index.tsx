import { createFileRoute } from "@tanstack/react-router";
import { navigationRoutes } from "../layout/navigation-routes";
import { lazyPage } from "../layout/page-loading";

const BackupsPage = lazyPage(() => import("../features/backups/BackupsPage").then((module) => module.BackupsPage));

export const Route = createFileRoute("/backups/")({
  staticData: { access: "backup", title: navigationRoutes.backups },
  component: BackupsPage,
});
