import { createFileRoute } from "@tanstack/react-router";
import { BackupJobPage } from "../features/backups/BackupJobPage";
import { backups, recordParams } from "../lib/route-meta";

export const Route = createFileRoute("/backups/jobs/$jobId")({
  caseSensitive: false,
  params: { parse: recordParams },
  staticData: { access: "backup", title: "备份与恢复作业", parent: backups },
  component: Page,
});

function Page() {
  const { jobId } = Route.useParams();
  return <BackupJobPage key={jobId} jobId={jobId} />;
}
