import { useEffect, useId, useState, type FormEvent, type ReactNode } from "react";
import {
  Alert, Button, Dialog, Form, Input, PageLayout, PropertyItem, PropertyList,
  Select, Spinner, Text, Timeline, Title, useToast,
} from "@bixlab/mtone";
import { api, errorMessage, originHeader } from "../../api";
import { useSession } from "../../auth";
import { navigate } from "../../router";
import {
  canManageTasks, priorityLabels, statusLabels, TaskFields, TaskState,
  type Task, type TaskDetail, type TaskDraft, type TaskStatus,
} from "./TaskFields";

const fieldLabels = { title: "标题", description: "说明", priority: "优先级", dueDate: "截止日期" };

function studentAction(current: TaskStatus, next: TaskStatus) {
  if (next === "pending_review") return "提交验收";
  if (current === "pending_review") return "撤回提交";
  return current === "returned" ? "继续任务" : "开始任务";
}

export function TaskDetailPage({ taskId }: { taskId: string }) {
  const { session } = useSession();
  const manager = canManageTasks(session?.effective);
  const toast = useToast();
  const [detail, setDetail] = useState<TaskDetail>();
  const [error, setError] = useState("");
  const [dialog, setDialog] = useState<"edit" | "status">();
  const [saving, setSaving] = useState(false);
  const [reload, setReload] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      try {
        const result = await api.GET("/api/tasks/{taskId}", { params: { path: { taskId } }, signal: controller.signal });
        if (result.data) {
          setDetail(result.data);
          setError("");
        } else {
          setDetail(undefined);
          setError(errorMessage(result.error, "无法读取任务"));
        }
      } catch {
        if (!controller.signal.aborted) setError("无法读取任务");
      }
    }
    void load();
    return () => controller.abort();
  }, [taskId, reload]);

  async function changeStatus(task: Task, status: TaskStatus, note?: string) {
    const result = await api.POST("/api/tasks/{taskId}/status", {
      params: { path: { taskId }, header: originHeader() },
      body: { version: task.version, status, ...(note?.trim() && { note }) },
    });
    if (!result.data) {
      if (!manager && result.response.status === 409) setReload((value) => value + 1);
      throw new Error(errorMessage(result.error, "无法更新状态"));
    }
    setDetail(result.data);
    setError("");
    toast.success({ title: statusLabels[status] });
  }

  async function runStudentAction(task: Task, status: TaskStatus) {
    setSaving(true);
    try {
      await changeStatus(task, status);
    } catch (failure) {
      setError(errorMessage(failure, "无法更新状态"));
    } finally {
      setSaving(false);
    }
  }

  const task = detail?.task;
  return (
    <PageLayout title={task?.title ?? "任务详情"} bordered={false} actions={
      <div className="lt-row">
        <Button variant="ghost" onClick={() => navigate("/tasks")}>返回任务</Button>
        {task?.permissions.edit && <Button variant="outline" onClick={() => setDialog("edit")}>编辑任务</Button>}
        {manager && task && task.permissions.transitions.length > 0 && (
          <Button tone="accent" variant="solid" onClick={() => setDialog("status")}>更改状态</Button>
        )}
        {!manager && task?.permissions.transitions.map((status) => (
          <Button key={status} disabled={saving} tone="accent" variant={status === "pending_review" ? "solid" : "outline"}
            onClick={() => void runStudentAction(task, status)}>
            {studentAction(task.status, status)}
          </Button>
        ))}
      </div>
    }>
      <div className="lt-stack">
        {error && <Alert tone="error" title={error} />}
        {!detail ? !error && <Spinner label="加载任务" /> : (
          <>
            <PropertyList>
              <PropertyItem label="状态"><TaskState task={detail.task} /></PropertyItem>
              <PropertyItem label="执行人">{detail.task.assignee.name}</PropertyItem>
              <PropertyItem label="创建人">{detail.task.createdBy.name}</PropertyItem>
              <PropertyItem label="优先级">{priorityLabels[detail.task.priority]}</PropertyItem>
              <PropertyItem label="截止日期">{detail.task.dueDate ?? "—"}</PropertyItem>
              {detail.task.completedAt && (
                <PropertyItem label="完成时间">{new Date(detail.task.completedAt).toLocaleString("zh-CN")}</PropertyItem>
              )}
              {detail.task.description && (
                <PropertyItem label="说明"><Text style={{ whiteSpace: "pre-wrap" }}>{detail.task.description}</Text></PropertyItem>
              )}
            </PropertyList>
            <section aria-label="时间线">
              <Title level={3}>时间线</Title>
              <Timeline timeWidth="10em" items={detail.timeline.map((event) => ({
                key: event.id,
                time: new Date(event.occurredAt).toLocaleString("zh-CN"),
                title: event.kind === "created" ? "创建任务" : event.kind === "updated"
                  ? `更新${event.changedFields.map((field) => fieldLabels[field]).join("、")}`
                  : `${event.beforeStatus ? statusLabels[event.beforeStatus] + " → " : ""}${statusLabels[event.afterStatus]}`,
                content: (
                  <div className="lt-stack lt-stack--sm">
                    <Text muted>{event.actor.name}{event.assignee.id !== detail.task.assignee.id && ` · 执行人 ${event.assignee.name}`}</Text>
                    {event.note && <Text style={{ whiteSpace: "pre-wrap" }}>{event.note}</Text>}
                  </div>
                ),
              }))} />
            </section>
          </>
        )}
      </div>
      {task && dialog === "edit" && <EditTaskDialog task={task} close={() => setDialog(undefined)} save={async (draft) => {
        const { dueDate, ...editable } = draft;
        const result = await api.PATCH("/api/tasks/{taskId}", {
          params: { path: { taskId }, header: originHeader() },
          body: { ...editable, version: task.version, ...(task.permissions.editDueDate && { dueDate }) },
        });
        if (!result.data) {
          throw new Error(errorMessage(result.error, "无法保存任务"));
        }
        setDetail(result.data);
        toast.success({ title: "任务已保存" });
      }} />}
      {task && dialog === "status" && (
        <StatusDialog task={task} close={() => setDialog(undefined)} save={(status, note) => changeStatus(task, status, note)} />
      )}
    </PageLayout>
  );
}

function TaskDialog({
  title, submitLabel, close, save, children,
}: {
  title: string;
  submitLabel: string;
  close: () => void;
  save: () => Promise<void>;
  children: ReactNode;
}) {
  const formId = useId();
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (saving) return;
    setSaving(true);
    setError("");
    try {
      await save();
      close();
    } catch (failure) {
      setError(errorMessage(failure, "操作失败，请稍后重试"));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog open title={title} onOpenChange={(open) => { if (!open && !saving) close(); }} footer={
      <div className="lt-row">
        <Button disabled={saving} variant="ghost" onClick={close}>取消</Button>
        <Button form={formId} type="submit" tone="accent" variant="solid" loading={saving}>{submitLabel}</Button>
      </div>
    }>
      <Form id={formId} className="lt-stack" onSubmit={submit}>
        {error && <Alert tone="error" title={error} />}
        {children}
      </Form>
    </Dialog>
  );
}

function EditTaskDialog({ task, close, save }: { task: Task; close: () => void; save: (draft: TaskDraft) => Promise<void> }) {
  const [draft, setDraft] = useState<TaskDraft>({
    title: task.title,
    description: task.description,
    priority: task.priority,
    dueDate: task.dueDate,
  });
  return (
    <TaskDialog title="编辑任务" submitLabel="保存" close={close} save={() => save(draft)}>
      <TaskFields value={draft} onChange={setDraft} showDueDate={task.permissions.editDueDate} />
    </TaskDialog>
  );
}

function StatusDialog({ task, close, save }: { task: Task; close: () => void; save: (status: TaskStatus, note: string) => Promise<void> }) {
  const [status, setStatus] = useState<TaskStatus>();
  const [note, setNote] = useState("");
  return (
    <TaskDialog title="更改状态" submitLabel="保存状态" close={close} save={async () => {
      if (!status) throw new Error("请选择状态");
      await save(status, note);
    }}>
      <Form.Item label="状态" required>
        <Select
          placeholder="选择状态"
          options={task.permissions.transitions.map((value) => ({ value, label: statusLabels[value] }))}
          value={status}
          onValueChange={(value) => setStatus(value ? (value as TaskStatus) : undefined)}
        />
      </Form.Item>
      <Form.Item label="备注">
        <Input.TextArea aria-label="备注" value={note} onChange={(event) => setNote(event.target.value)} />
      </Form.Item>
    </TaskDialog>
  );
}
