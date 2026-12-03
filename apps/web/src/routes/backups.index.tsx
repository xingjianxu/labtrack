import { createFileRoute } from "@tanstack/react-router";
import { BackupsPage } from "../features/backups/BackupsPage";
import { backups } from "../lib/route-meta";

export const Route = createFileRoute("/backups/")({
  staticData: { access: "backup", title: backups.label },
  component: BackupsPage,
});
