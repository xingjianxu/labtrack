import { useEffect, useState } from "react";
import { Alert, Card, Link, PropertyItem, PropertyList, Spinner, Text, Title } from "@bixlab/mtone";
import type { components } from "@labtrack/api-client";
import { api, errorMessage } from "../../lib/api";
import { backupsPath } from "../../lib/navigation";
import { useDetailBreadcrumb } from "../../layout/breadcrumbs";

type Job = components["schemas"]["Job"];

export function backupJobPath(id: string) {
  return `${backupsPath}/jobs/${encodeURIComponent(id)}`;
}

export function backupDownloadPath(id: string) {
  return `/api/admin/backups/${encodeURIComponent(id)}/download`;
}

export function pendingBackupJob(job: Job) {
  return job.status === "queued" || job.status === "running";
}

export function backupJobStatus(job: Job) {
  const restore = job.kind === "restore";
  switch (job.status) {
    case "queued": return "已排队";
    case "running": return restore ? "回退中" : "备份中";
    case "succeeded": return restore ? "回退完成" : "备份完成";
    case "failed": return restore ? "回退失败" : "备份失败";
  }
}

export function BackupJobPage({ jobId }: { jobId: string }) {
  const [job, setJob] = useState<Job>();
  const [problem, setProblem] = useState<{ message: string; retry: boolean }>();

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    let timer: number | undefined;

    async function readJob() {
      try {
        const result = await api.GET("/api/jobs/{jobId}", { params: { path: { jobId } }, signal });
        if (signal.aborted) return;
        if (result.data?.kind === "backup" || result.data?.kind === "restore") {
          setJob(result.data);
          setProblem(undefined);
          if (pendingBackupJob(result.data)) timer = window.setTimeout(readJob, 1500);
          return;
        }
        const retry = result.response.status >= 500;
        if (!retry) setJob(undefined);
        setProblem({ message: errorMessage(result.error, "无法读取备份或回退作业"), retry });
        if (retry) timer = window.setTimeout(readJob, 5000);
      } catch {
        if (signal.aborted) return;
        setProblem({ message: "无法读取作业，正在重试", retry: true });
        timer = window.setTimeout(readJob, 5000);
      }
    }

    void readJob();
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [jobId]);

  const title = job?.kind === "restore" ? "整体回退作业" : "备份与恢复作业";
  useDetailBreadcrumb(title);
  return <div className="lt-stack">
    <Title level={2} style={{ margin: 0 }}>{title}</Title>
    {problem && <Alert tone={problem.retry ? "warning" : "error"} title={problem.message} />}
    {!job && !problem && <Spinner label="加载作业" />}
    {job && <Card>
      <div className="lt-stack">
        <Text role="status">{backupJobStatus(job)}{problem?.retry && "（上次状态）"}</Text>
        {job.error && <Alert tone="error" title={job.error.message} />}
        <PropertyList>
          <PropertyItem label="作业 ID"><Text code>{job.id}</Text></PropertyItem>
          <PropertyItem label="提交时间"><time dateTime={job.createdAt}>{new Date(job.createdAt).toLocaleString("zh-CN")}</time></PropertyItem>
          <PropertyItem label="更新时间"><time dateTime={job.updatedAt}>{new Date(job.updatedAt).toLocaleString("zh-CN")}</time></PropertyItem>
          {job.restore && <>
            <PropertyItem label="目标备份 ID"><Text code>{job.restore.targetBackupId}</Text></PropertyItem>
            <PropertyItem label="目标快照时间"><time dateTime={job.restore.targetSnapshotAt}>{job.restore.targetSnapshotAt}</time></PropertyItem>
            <PropertyItem label="恢复前备份">
              {job.restore.preRestoreBackupId ? <div className="lt-row">
                <Text code>{job.restore.preRestoreBackupId}</Text>
                <Link href={backupDownloadPath(job.restore.preRestoreBackupId)}>下载恢复前备份</Link>
              </div> : "尚未发布"}
            </PropertyItem>
          </>}
        </PropertyList>
      </div>
    </Card>}
  </div>;
}
