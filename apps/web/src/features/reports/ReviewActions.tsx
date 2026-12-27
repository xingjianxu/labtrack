import { useEffect, useState } from "react";
import { Alert, Button, Form, Input, Select, Tag, Text, useToast } from "@bixlab/mtone";
import { PageLink as Link } from "../../lib/page-link";
import { api, errorMessage, originHeader } from "../../lib/api";
import { CreateTaskDialog } from "../tasks/CreateTaskDialog";
import { TaskConfirmation, TaskConfirmationDialog } from "../tasks/TaskConfirmation";
import { TaskDialog } from "../tasks/TaskDialog";
import { taskTopicOptions, type Task } from "../tasks/TaskFields";
import type { Report } from "./queries";

type Progress = Report["progress"][number];

export function ProgressAttribution({ attribution }: { attribution: Progress["attribution"] }) {
  switch (attribution.kind) {
    case "topic":
      return <Link href={`/topics/${attribution.id}`}>{attribution.title}</Link>;
    case "unavailable":
      return <Text muted>归属课题不可查看</Text>;
    case "independent":
      return <Text muted>独立进展</Text>;
  }
}

const reviewTime = new Intl.DateTimeFormat("zh-CN", {
  timeZone: "Asia/Shanghai", dateStyle: "medium", timeStyle: "short",
});

export function ReviewActions({ report, onChanged, onRead }: {
  report: Report;
  onChanged: () => void;
  onRead: (readAt: string) => void;
}) {
  const toast = useToast();
  const [dialog, setDialog] = useState<"feedback" | "task">();
  const [body, setBody] = useState("");
  const [marking, setMarking] = useState(false);
  const [error, setError] = useState("");
  const { studentId, studentName, weekStart, version } = report;
  const params = { path: { studentId, weekStart }, header: originHeader() };

  async function markRead() {
    setMarking(true);
    setError("");
    try {
      const result = await api.POST("/api/reports/{studentId}/{weekStart}/read", { params, body: { version } });
      if (!result.data) {
        if (result.response.status === 409) onChanged();
        throw new Error(errorMessage(result.error, "无法记录已阅"));
      }
      onRead(result.data.readAt);
    } catch (failure) {
      setError(errorMessage(failure, "无法记录已阅"));
    } finally {
      setMarking(false);
    }
  }

  async function sendFeedback() {
    if (!body.trim()) throw new Error("请填写反馈内容");
    const result = await api.POST("/api/reports/{studentId}/{weekStart}/feedback", {
      params,
      body: { version, body },
    });
    if (!result.data) throw new Error(errorMessage(result.error, "无法发送反馈"));
    onChanged();
    toast.success({ title: "反馈已发送" });
  }

  return <>
    {report.canReview && <div className="lt-row">
      {report.readAt ? <Tag tone="success">已阅</Tag>
        : <Button variant="outline" loading={marking} onClick={() => void markRead()}>标记已阅</Button>}
      <Button variant="outline" onClick={() => { setBody(""); setDialog("feedback"); }}>反馈</Button>
      {report.canCreateTask && <Button variant="outline" onClick={() => setDialog("task")}>交办任务</Button>}
    </div>}
    {!report.canReview && report.readAt && <Tag tone="success">已阅</Tag>}
    {error && <Alert tone="error" title={error} />}
    {report.feedback.length > 0 && <section className="lt-stack lt-stack--sm" aria-label="导师反馈">
      <Text strong>导师反馈</Text>
      <ul className="lt-stack lt-stack--sm">
        {report.feedback.map((feedback) => <li key={feedback.id}>
          <div className="lt-row">
            <Text strong>{feedback.advisorName}</Text>
            <time dateTime={feedback.createdAt}>{reviewTime.format(new Date(feedback.createdAt))}</time>
            <Text muted>版本 {feedback.version}</Text>
          </div>
          <p>{feedback.body}</p>
        </li>)}
      </ul>
    </section>}
    {report.followUpTasks.length > 0 && <section className="lt-stack lt-stack--sm" aria-label="后续任务">
      <Text strong>后续任务</Text>
      <ul className="lt-stack lt-stack--sm">
        {report.followUpTasks.map((task) => <li key={task.id}><Link href={`/tasks/${task.id}`}>{task.title}</Link></li>)}
      </ul>
    </section>}
    {dialog === "feedback" && <TaskDialog title="反馈" submitLabel="发送反馈" close={() => setDialog(undefined)}
      save={sendFeedback}>
      {(saving) => <Form.Item label="反馈内容" required>
        <Input.TextArea aria-label="反馈内容" value={body} maxLength={4000} required disabled={saving}
          onChange={(event) => setBody(event.target.value)} />
      </Form.Item>}
    </TaskDialog>}
    {dialog === "task" && <CreateTaskDialog
      reportContext={{ studentId, studentName, weekStart, version, topics: report.taskTopics }}
      onClose={() => setDialog(undefined)} onSaved={() => {
        onChanged();
        toast.success({ title: "任务已交办" });
      }} />}
  </>;
}

export function ProgressReview({ progress, canReview, onChanged }: {
  progress: Progress;
  canReview: boolean;
  onChanged: () => void;
}) {
  const toast = useToast();
  const [editingVersion, setEditingVersion] = useState<number>();
  const [reason, setReason] = useState("");
  const [valid, setValid] = useState(progress.valid);
  const [topicId, setTopicId] = useState(progress.topicId);
  const topics = taskTopicOptions(progress.correctionTopics);
  if (progress.topicId && !topics.some(({ value }) => value === progress.topicId)) {
    topics.push({ value: progress.topicId, label: "保留当前归属" });
  }

  async function submit(version: number) {
    if (!reason.trim()) throw new Error("请填写纠正理由");
    const result = await api.POST("/api/progress/{id}/corrections", {
      params: { path: { id: progress.id }, header: originHeader() },
      body: { version, reason, valid, topicId },
    });
    if (!result.data) throw new Error(errorMessage(result.error, "无法纠正进展"));
    onChanged();
    toast.success({ title: "进展纠正已保存" });
  }

  return <>
    {canReview && <Button size="sm" variant="outline" onClick={() => {
      setReason("");
      setValid(progress.valid);
      setTopicId(progress.topicId);
      setEditingVersion(progress.version);
    }}>纠正进展</Button>}
    {progress.corrections.length > 0 && <ul className="lt-stack lt-stack--sm" aria-label="纠正记录">
      {progress.corrections.map((entry) => <li key={entry.id}>
        <div className="lt-row">
          <Text strong>{entry.advisorName}</Text>
          <Tag tone={entry.valid ? "success" : "warning"}>{entry.valid ? "有效" : "不计入进展"}</Tag>
          <time dateTime={entry.createdAt}>{reviewTime.format(new Date(entry.createdAt))}</time>
        </div>
        {entry.attributionChanged && <div className="lt-row">
          <Text muted>原归属</Text>
          <ProgressAttribution attribution={entry.previousAttribution} />
          <Text muted>纠正后归属</Text>
          <ProgressAttribution attribution={entry.attribution} />
        </div>}
        <p>{entry.reason}</p>
      </li>)}
    </ul>}
    {editingVersion !== undefined && <TaskDialog title="纠正进展" submitLabel="保存纠正"
      close={() => setEditingVersion(undefined)} save={() => submit(editingVersion)}>
      {(saving) => <>
        <Text>{progress.conclusion}</Text>
        <Select label="进展认定" value={valid ? "valid" : "invalid"} options={[
          { value: "valid", label: "有效" }, { value: "invalid", label: "不计入进展" },
        ]} disabled={saving} onValueChange={(value) => setValid(value === "valid")} />
        <Select label="归属课题" value={topicId ?? "independent"} disabled={saving}
          options={[{ value: "independent", label: "独立进展" }, ...topics]}
          onValueChange={(value) => setTopicId(value && value !== "independent" ? value : null)} />
        <Form.Item label="纠正理由" required>
          <Input.TextArea aria-label="纠正理由" value={reason} maxLength={4000} required disabled={saving}
            onChange={(event) => setReason(event.target.value)} />
        </Form.Item>
      </>}
    </TaskDialog>}
  </>;
}

function awaitingAcceptance(task: Task) {
  return task.status === "pending_review" && task.permissions.transitions.includes("completed");
}

export function ReviewTasks({ studentId }: { studentId: string }) {
  const toast = useToast();
  const [tasks, setTasks] = useState<Task[]>([]);
  const [reload, setReload] = useState(0);
  const [error, setError] = useState("");
  const [batch, setBatch] = useState<Task[]>();
  const [accepting, setAccepting] = useState<Task>();
  const refresh = () => setReload((value) => value + 1);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    const fail = (message: string) => {
      if (!signal.aborted) {
        setTasks([]);
        setError(message);
      }
    };
    void api.GET("/api/tasks", { params: { query: { assigneeId: studentId } }, signal }).then(({ data, error }) => {
      if (signal.aborted) return;
      if (!data) return fail(errorMessage(error, "无法读取待处理任务"));
      setError("");
      setTasks(data.filter((task) => task.assignee.id === studentId
        && (task.permissions.confirm || awaitingAcceptance(task))));
    }).catch(() => fail("无法读取待处理任务"));
    return () => controller.abort();
  }, [studentId, reload]);

  function confirmed() {
    refresh();
    toast.success({ title: "任务确认已处理" });
  }

  function conflict(message: string) {
    refresh();
    toast.error({ title: message });
  }

  async function accept(task: Task) {
    const result = await api.POST("/api/tasks/{taskId}/status", {
      params: { path: { taskId: task.id }, header: originHeader() },
      body: { version: task.version, status: "completed" },
    });
    if (!result.data) {
      if (result.response.status === 409) refresh();
      throw new Error(errorMessage(result.error, "无法验收任务"));
    }
    refresh();
    toast.success({ title: "任务已验收" });
  }

  if (error) return <Alert tone="error" title={error} action={<Button onClick={refresh}>重试</Button>} />;
  if (!tasks.length) return null;
  const pending = tasks.filter((task) => task.permissions.confirm);

  return <section className="lt-stack lt-stack--sm" aria-label="待处理任务">
    <div className="lt-row">
      <Text strong>待处理任务</Text>
      {pending.length > 1 && <Button size="sm" variant="outline"
        onClick={() => setBatch(pending)}>批量确认</Button>}
    </div>
    <ul className="lt-stack lt-stack--sm">
      {tasks.map((task) => <li key={task.id} className="lt-row">
        <Link href={`/tasks/${task.id}`}>{task.title}</Link>
        <TaskConfirmation task={task} onSaved={confirmed} onConflict={conflict} />
        {awaitingAcceptance(task) && <Button size="sm" variant="outline"
          onClick={() => setAccepting(task)}>验收任务</Button>}
      </li>)}
    </ul>
    {batch && <TaskConfirmationDialog tasks={batch} onClose={() => setBatch(undefined)}
      onSaved={confirmed} onConflict={conflict} />}
    {accepting && <TaskDialog title="验收任务" submitLabel="确认验收"
      close={() => setAccepting(undefined)} save={() => accept(accepting)}>
      <Text>{accepting.title}</Text>
    </TaskDialog>}
  </section>;
}
