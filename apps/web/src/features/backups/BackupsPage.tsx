import { beijingTime } from "../../lib/business-time";
import { useEffect, useState } from "react";
import {
  Alert, Button, Card, Dialog, PropertyItem, PropertyList, Spinner, Table, Text, Title,
} from "@bixlab/mtone";
import { PageLink as Link } from "../../lib/page-link";
import type { components } from "@labtrack/api-client";
import { api, errorMessage, formatBytes, originHeader } from "../../lib/api";
import { navigate } from "../../lib/navigation";
import { backupDownloadPath, backupJobPath, backupJobStatus, pendingBackupJob } from "./BackupJobPage";

type Backup = components["schemas"]["Backup"];
type BackupList = components["schemas"]["BackupList"];

const backupKinds: Record<Backup["kind"], string> = {
  scheduled: "定时",
  manual: "手动",
  pre_restore: "恢复前",
};

export function BackupsPage() {
  const [data, setData] = useState<BackupList>();
  const [target, setTarget] = useState<Backup>();
  const [saving, setSaving] = useState<"backup" | "restore">();
  const [readProblem, setReadProblem] = useState<{ message: string; retry: boolean }>();
  const [actionError, setActionError] = useState("");
  const [refresh, setRefresh] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    let timer: number | undefined;

    async function readList() {
      try {
        const result = await api.GET("/api/admin/backups", { signal });
        if (signal.aborted) return;
        if (result.data) {
          setData(result.data);
          setReadProblem(undefined);
          const pending = result.data.jobs.some(pendingBackupJob);
          timer = window.setTimeout(readList, pending ? 1500 : 5000);
          return;
        }
        const retry = result.response.status >= 500;
        if (!retry) {
          setData(undefined);
          setTarget(undefined);
        }
        setReadProblem({ message: errorMessage(result.error, "无法读取备份列表"), retry });
        if (retry) timer = window.setTimeout(readList, 5000);
      } catch {
        if (signal.aborted) return;
        setReadProblem({ message: "无法读取备份列表，正在重试", retry: true });
        timer = window.setTimeout(readList, 5000);
      }
    }

    void readList();
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [refresh]);

  const busy = data?.jobs.some(pendingBackupJob);
  const blocked = Boolean(!data || readProblem || saving || busy);
  const targetAvailable = target && data?.backups.some((backup) =>
    backup.id === target.id && backup.snapshotAt === target.snapshotAt,
  );

  async function submit(backup?: Backup) {
    if (blocked || (backup && !targetAvailable)) return;
    setSaving(backup ? "restore" : "backup");
    setActionError("");
    const header = originHeader();
    const failure = backup ? "无法提交回退作业" : "无法提交备份作业";
    try {
      const result = backup
        ? await api.POST("/api/admin/backups/{backupId}/restore", {
          params: { header, path: { backupId: backup.id } },
          body: { confirmed: true, snapshotAt: backup.snapshotAt },
        })
        : await api.POST("/api/admin/backups", { params: { header } });
      if (!result.data) {
        setActionError(errorMessage(result.error, failure));
      } else if (backup) {
        navigate(backupJobPath(result.data.id));
        return;
      } else {
        const job = result.data;
        setData((previous) => previous && {
          ...previous, jobs: [job, ...previous.jobs.filter((other) => other.id !== job.id)],
        });
      }
    } catch {
      setActionError(failure);
    } finally {
      setSaving(undefined);
      setRefresh((current) => current + 1);
    }
  }

  function closeDialog() {
    if (saving) return;
    setTarget(undefined);
    setActionError("");
  }

  return <div className="lt-stack">
    <div className="lt-row lt-row--between">
      <Title level={2} style={{ margin: 0 }}>备份与恢复</Title>
      <Button variant="solid" tone="accent" disabled={blocked} loading={saving === "backup"}
        onClick={() => void submit()}>创建备份</Button>
    </div>
    {readProblem && <Alert tone={readProblem.retry ? "warning" : "error"} title={readProblem.message} />}
    {!target && actionError && <Alert tone="error" title={actionError} />}
    {!data && !readProblem && <Spinner label="加载备份" />}
    {data && <>
      <Card title="可下载备份">
        {data.backups.length ? <div className="lt-table-wrap"><Table>
          <thead><tr><th>来源</th><th>快照时间</th><th>大小</th><th>备份 ID</th><th>操作</th></tr></thead>
          <tbody>{data.backups.map((backup) => <tr key={backup.id}>
            <td>{backupKinds[backup.kind]}</td>
            <td><time dateTime={backup.snapshotAt}>{backup.snapshotAt}</time></td>
            <td>{formatBytes(backup.sizeBytes)}</td>
            <td><Text code>{backup.id}</Text></td>
            <td><div className="lt-row">
              <Link href={backupDownloadPath(backup.id)}>下载</Link>
              <Button size="sm" variant="ghost" disabled={blocked} onClick={() => {
                setActionError("");
                setTarget(backup);
              }}>整体回退</Button>
            </div></td>
          </tr>)}</tbody>
        </Table></div> : <Text muted>暂无可下载的备份</Text>}
      </Card>
      <Card title="作业">
        {data.jobs.length ? <div className="lt-table-wrap"><Table>
          <thead><tr><th>类型</th><th>提交时间</th><th>目标快照时间</th><th>状态</th><th>作业 ID</th></tr></thead>
          <tbody>{data.jobs.map((job) => <tr key={job.id}>
            <td>{job.kind === "restore" ? "整体回退" : "备份"}</td>
            <td><time dateTime={job.createdAt}>{beijingTime(job.createdAt, true)}</time></td>
            <td>{job.restore ? <time dateTime={job.restore.targetSnapshotAt}>{job.restore.targetSnapshotAt}</time> : "—"}</td>
            <td>{backupJobStatus(job)}</td>
            <td><Link href={backupJobPath(job.id)}>{job.id}</Link></td>
          </tr>)}</tbody>
        </Table></div> : <Text muted>暂无作业</Text>}
      </Card>
    </>}
    {target && <Dialog open title="确认整体回退" onOpenChange={(open) => { if (!open) closeDialog(); }}
      footer={<div className="lt-row">
        <Button variant="ghost" disabled={Boolean(saving)} onClick={closeDialog}>取消</Button>
        <Button variant="solid" tone="danger" disabled={blocked || !targetAvailable} loading={saving === "restore"}
          onClick={() => void submit(target)}>确认回退</Button>
      </div>}>
      <div className="lt-stack">
        <PropertyList>
          <PropertyItem label="目标快照时间"><time dateTime={target.snapshotAt}>{target.snapshotAt}</time></PropertyItem>
          <PropertyItem label="目标备份 ID"><Text code>{target.id}</Text></PropertyItem>
        </PropertyList>
        <Text>当前开发实例的数据库和上传文件将一起回退到此时刻，此后的更改会从当前实例移除。服务会暂停写入并创建和验证恢复前备份。回退成功后需重新登录。</Text>
        {actionError && <Alert tone="error" title={actionError} />}
        {readProblem ? <Alert tone="warning" title={readProblem.message} /> : !targetAvailable ? (
          <Alert tone="warning" title="所选备份已不可用，请重新选择" />
        ) : busy && <Alert tone="warning" title="已有备份或回退作业，请稍后重试" />}
      </div>
    </Dialog>}
  </div>;
}
