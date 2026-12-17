import { useEffect, useState } from "react";
import {
  Alert, Button, Card, Dialog, Empty, Popconfirm, Select, Spinner, Text, useToast,
} from "@bixlab/mtone";
import { BlockEditor, type BlockEditorInput } from "@bixlab/mtone-blockeditor";
import type { components } from "@labtrack/api-client";
import { api, errorMessage, originHeader, uploadOwnedFile } from "../../lib/api";
import { TaskDiscussion } from "../guidance/TaskDiscussion";
import { StudentProfileCard } from "../people/StudentDirectory";
import { TaskAttachments } from "./TaskAttachments";
import { TaskDialog } from "./TaskDialog";
import "@bixlab/mtone-blockeditor/styles.css";

type Materials = components["schemas"]["TaskMaterials"];
type Log = components["schemas"]["TaskLog"];
type LogVersion = components["schemas"]["TaskLogVersion"];
function dateLabel(value: string) {
  return new Date(value).toLocaleString("zh-CN");
}

export function TaskMaterialsPanel({ taskId, taskVersion, refreshTask }: {
  taskId: string;
  taskVersion: number;
  refreshTask: () => void;
}) {
  const toast = useToast();
  const [materials, setMaterials] = useState<Materials>();
  const [error, setError] = useState("");
  const [editing, setEditing] = useState<Log | null>();
  const [historyId, setHistoryId] = useState<string>();

  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      try {
        const result = await api.GET("/api/tasks/{taskId}/materials", {
          params: { path: { taskId } }, signal: controller.signal,
        });
        if (controller.signal.aborted) return;
        if (!result.data) {
          setMaterials(undefined);
          setError(errorMessage(result.error, "无法读取任务材料"));
          return;
        }
        setMaterials(result.data);
        setError("");
        if (result.data.taskVersion > taskVersion) refreshTask();
      } catch {
        if (!controller.signal.aborted) setError("无法读取任务材料");
      }
    }
    void load();
    return () => controller.abort();
  }, [taskId, taskVersion, refreshTask]);

  if (!materials) {
    return error ? <Alert tone="error" title={error} /> : <Spinner label="加载任务材料" />;
  }

  const current = materials.taskVersion === taskVersion;
  const mayWrite = current && materials.permissions.writeStudentMaterials;
  const history = materials.logs.find((log) => log.id === historyId);

  async function deleteLog(log: Log) {
    const result = await api.DELETE("/api/tasks/{taskId}/logs/{logId}", {
      params: { path: { taskId, logId: log.id }, query: { version: log.version }, header: originHeader() },
    });
    refreshTask();
    if (result.response.status !== 204) {
      throw new Error(errorMessage(result.error, "无法删除日志"));
    }
    toast.success({ title: "日志已删除" });
  }

  return (
    <>
      {error && <Alert tone="error" title={error} />}
      <Card title="进度日志" extra={mayWrite && (
        <Button size="sm" tone="accent" variant="solid" onClick={() => setEditing(null)}>新增日志</Button>
      )}>
        {materials.logs.length === 0 ? <Empty title="暂无进度日志" /> : (
          <div className="lt-stack">
            {materials.logs.map((log) => (
              <Card key={log.id} id={`log-${log.id}`} type="inner" title={
                <>
                  <StudentProfileCard personId={log.author.id} name={log.author.name} />
                  {` · ${dateLabel(log.createdAt)}`}
                </>
              } extra={
                <div className="lt-row">
                  <Button size="sm" variant="ghost" onClick={() => setHistoryId(log.id)}>历史版本</Button>
                  {mayWrite && log.permissions.edit && (
                    <Button size="sm" variant="outline" onClick={() => setEditing(log)}>编辑日志</Button>
                  )}
                  {current && log.permissions.delete && (
                    <Popconfirm
                      title="删除日志及其历史版本？"
                      okText="确认"
                      cancelText="取消"
                      onConfirm={() => deleteLog(log)}
                      onConfirmError={(failure) => toast.error({ title: errorMessage(failure, "无法删除日志") })}
                      trigger={<Button size="sm" variant="ghost" tone="danger">删除日志</Button>}
                    />
                  )}
                </div>
              }>
                <BlockEditor
                  documentKey={`task-log-${log.id}-${log.version}`}
                  initialContent={log.blocks as BlockEditorInput[]}
                  label="进度日志"
                  locale="zh"
                  readOnly
                  borderless
                />
              </Card>
            ))}
          </div>
        )}
      </Card>
      <TaskAttachments
        taskId={taskId}
        purpose="student_material"
        canUpload={mayWrite}
        attachments={materials.attachments}
        refreshTask={refreshTask}
      />
      <TaskAttachments
        taskId={taskId}
        purpose="advisor_reference"
        canUpload={current && materials.permissions.addAdvisorReference}
        attachments={materials.attachments}
        refreshTask={refreshTask}
      />
      <TaskDiscussion taskId={taskId} taskVersion={taskVersion} />
      {editing !== undefined && (
        <EditLog taskId={taskId} log={editing} close={() => setEditing(undefined)} refreshTask={refreshTask} />
      )}
      {history && (
        <LogHistory
          key={history.id}
          taskId={taskId}
          log={history}
          canDelete={current && history.permissions.delete}
          close={() => setHistoryId(undefined)}
          refreshTask={refreshTask}
        />
      )}
    </>
  );
}

function EditLog({ taskId, log, close, refreshTask }: {
  taskId: string;
  log: Log | null;
  close: () => void;
  refreshTask: () => void;
}) {
  const toast = useToast();
  const [blocks, setBlocks] = useState<Log["blocks"]>(log?.blocks ?? []);

  async function save() {
    const result = log
      ? await api.PATCH("/api/tasks/{taskId}/logs/{logId}", {
        params: { path: { taskId, logId: log.id }, header: originHeader() },
        body: { version: log.version, blocks },
      })
      : await api.POST("/api/tasks/{taskId}/logs", {
        params: { path: { taskId }, header: originHeader() },
        body: { blocks },
      });
    if (result.data || result.response.status === 409 || result.response.status === 404) refreshTask();
    if (!result.data) throw new Error(errorMessage(result.error, "无法保存日志"));
    toast.success({ title: "日志已保存" });
  }

  return (
    <TaskDialog title={log ? "编辑日志" : "新增日志"} submitLabel="保存日志" close={close} save={save}>
      {(saving) => (
        <BlockEditor
          documentKey={log ? `edit-task-log-${log.id}-${log.version}` : `new-task-log-${taskId}`}
          initialContent={log?.blocks as BlockEditorInput[] | undefined}
          label="日志正文"
          locale="zh"
          readOnly={saving}
          onChange={setBlocks}
          uploadFile={async (file) => {
            try {
              const metadata = await uploadOwnedFile("task", taskId, "student_material", file);
              return `/api/files/${metadata.id}`;
            } finally {
              refreshTask();
            }
          }}
        />
      )}
    </TaskDialog>
  );
}

function LogHistory({ taskId, log, canDelete, close, refreshTask }: {
  taskId: string;
  log: Log;
  canDelete: boolean;
  close: () => void;
  refreshTask: () => void;
}) {
  const toast = useToast();
  const [history, setHistory] = useState<LogVersion[]>();
  const [selection, setSelection] = useState<string | null>(null);
  const [error, setError] = useState("");
  const logId = log.id;

  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      try {
        const result = await api.GET("/api/tasks/{taskId}/logs/{logId}/versions", {
          params: { path: { taskId, logId } }, signal: controller.signal,
        });
        if (controller.signal.aborted) return;
        if (result.data) setHistory(result.data);
        else setError(errorMessage(result.error, "无法读取历史版本"));
      } catch {
        if (!controller.signal.aborted) setError("无法读取历史版本");
      }
    }
    void load();
    return () => controller.abort();
  }, [taskId, logId]);

  async function remove(version: number) {
    const result = await api.DELETE("/api/tasks/{taskId}/logs/{logId}/versions/{version}", {
      params: { path: { taskId, logId, version }, header: originHeader() },
    });
    refreshTask();
    if (result.response.status !== 204) {
      throw new Error(errorMessage(result.error, "无法删除历史版本"));
    }
    setHistory((list) => list?.filter((snapshot) => snapshot.version !== version));
    toast.success({ title: `已删除快照 v${version}` });
  }

  const snapshot = history?.find((item) => String(item.version) === selection) ?? history?.at(-1);
  return (
    <Dialog open title="日志历史版本" onOpenChange={(open) => { if (!open) close(); }} footer={
      <Button variant="outline" onClick={close}>关闭</Button>
    }>
      {error ? <Alert tone="error" title={error} /> : !history ? <Spinner label="加载历史版本" />
        : !snapshot ? <Empty title="暂无历史快照" /> : (
          <div className="lt-stack">
            <div className="lt-row">
              <Select
                aria-label="日志版本"
                options={history.map((item) => ({
                  value: String(item.version),
                  label: `v${item.version} · ${dateLabel(item.savedAt)}`,
                }))}
                value={String(snapshot.version)}
                onValueChange={setSelection}
              />
              {canDelete && (
                <Popconfirm
                  title={`删除日志快照 v${snapshot.version}？`}
                  okText="确认"
                  cancelText="取消"
                  onConfirm={() => remove(snapshot.version)}
                  onConfirmError={(failure) => toast.error({ title: errorMessage(failure, "无法删除历史版本") })}
                  trigger={<Button variant="outline" tone="danger">删除此版本</Button>}
                />
              )}
            </div>
            <Text muted>
              <StudentProfileCard personId={snapshot.author.id} name={snapshot.author.name} />
            </Text>
            <BlockEditor
              documentKey={`task-history-${logId}-${snapshot.version}`}
              initialContent={snapshot.blocks as BlockEditorInput[]}
              label="历史正文"
              locale="zh"
              readOnly
            />
          </div>
        )}
    </Dialog>
  );
}
