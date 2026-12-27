import { createFileRoute } from "@tanstack/react-router";
import { navigationRoutes } from "../layout/navigation-routes";
import { recordParams } from "../lib/route-meta";
import { lazyPage } from "../layout/page-loading";

const BackupJobPage = lazyPage(() => import("../features/backups/BackupJobPage").then((module) => module.BackupJobPage));

export const Route = createFileRoute("/backups/jobs/$jobId")({
  caseSensitive: false,
  params: { parse: recordParams },
  staticData: { access: "backup", title: "备份与恢复作业", parent: navigationRoutes.backups },
  component: Page,
});

function Page() {
  const { jobId } = Route.useParams();
  return <BackupJobPage key={jobId} jobId={jobId} />;
}
