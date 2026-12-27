import { useCallback, useEffect, useRef, useState } from "react";
import {
  Alert, Button, Form, InlineList, Input, Link, PageLayout, PropertyItem, PropertyList,
  Select, Spinner, Text, Timeline, Title, useToast,
} from "@bixlab/mtone";
import { createLink } from "@tanstack/react-router";
import type { components } from "@labtrack/api-client";
import { api, errorMessage, originHeader } from "../../lib/api";
import { useSession } from "../auth/session";
import { useRoute } from "../../lib/navigation";
import { StudentProfileCard } from "../people/StudentDirectory";
import { TaskConfirmation } from "./TaskConfirmation";
import { dispositionActionLabels, TaskDisposition, TaskDispositionLinks } from "./TaskDisposition";
import { TaskHandoff } from "./TaskHandoff";
import { TaskDialog } from "./TaskDialog";
import { TaskMaterialsPanel } from "./TaskMaterialsPanel";
import { TopicTransfer, TopicTransferRequests } from "./TopicTransfer";
import {
  canManageTasks, canTransferTask, confirmationLabels, priorityLabels, statusLabels, TaskFields, TaskState, TaskTopicField, useTaskTopics,
  type Task, type TaskDetail, type TaskDraft, type TaskStatus,
} from "./TaskFields";
import { useDetailBreadcrumb } from "../../layout/breadcrumbs";

const RouteLink = createLink(Link);

const fieldLabels = { title: "标题", description: "说明", expectedOutcome: "预期成果", priority: "优先级", dueDate: "截止日期" };
const eventLabels = {
  confirmed: "确认任务",
  declined: "不采纳任务",
  deadline_requested: "申请改期",
  deadline_approved: "批准改期",
  deadline_rejected: "驳回改期",
  reassigned: "转派任务",
  topic_changed: "调整课题归属",
  log_created: "新增日志",
  log_updated: "更新日志",
  log_deleted: "删除日志",
  log_version_deleted: "删除日志快照",
  attachment_added: "添加附件",
  attachment_replaced: "替换附件",
  attachment_unlinked: "撤下附件",
};

function eventTitle(event: TaskDetail["timeline"][number]) {
  switch (event.kind) {
    case "created":
      return "创建任务";
    case "updated":
      return `更新${event.changedFields.map((field) => fieldLabels[field]).join("、")}`;
    case "status_changed":
      return `${event.beforeStatus ? statusLabels[event.beforeStatus] + " → " : ""}${statusLabels[event.afterStatus]}`;
    case "disposition_changed":
      return event.disposition ? dispositionActionLabels[event.disposition.action] : "任务处置";
    default: {
      const title = eventLabels[event.kind];
      return event.material && "version" in event.material ? `${title} v${event.material.version}` : title;
    }
  }
}

function studentAction(current: TaskStatus, next: TaskStatus) {
  if (next === "pending_review") return "提交验收";
  if (current === "pending_review") return "撤回提交";
  return current === "returned" ? "继续任务" : "开始任务";
}

type DetailDialog =
  | { kind: "edit" | "status" }
  | { kind: "topic"; task: Task; currentTitle?: string }
  | { kind: "transfer"; task: Task; topicId?: string };

export function TaskDetailPage({ taskId }: { taskId: string }) {
  const { session } = useSession();
  const { hash } = useRoute();
  const recordAnchor = hash.slice(1);
  const manager = canManageTasks(session?.effective);
  const advisor = session?.effective.kind === "advisor";
  const personId = session?.effective.personId;
  const toast = useToast();
  const [detail, setDetail] = useState<TaskDetail>();
  const [journalLinks, setJournalLinks] = useState<components["schemas"]["TaskJournalLink"][]>([]);
  const [error, setError] = useState("");
  const [dialog, setDialog] = useState<DetailDialog>();
  const [saving, setSaving] = useState(false);
  const [reload, setReload] = useState(0);
  const content = useRef<HTMLDivElement>(null);
  const refresh = useCallback(() => setReload((value) => value + 1), []);
  useEffect(() => {
    if (!content.current || !/^(event|log)-/.test(recordAnchor)) return;

    // Keep the record in view while materials and their editors expand above it.
    const observer = new ResizeObserver(() => {
      document.getElementById(recordAnchor)?.scrollIntoView({ block: "center" });
    });
    observer.observe(content.current);
    const controller = new AbortController();
    function stop() {
      observer.disconnect();
      controller.abort();
    }
    for (const event of ["pointerdown", "wheel", "keydown"]) {
      window.addEventListener(event, stop, { signal: controller.signal });
    }
    return stop;
  }, [recordAnchor]);

  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      try {
        const result = await api.GET("/api/tasks/{taskId}", { params: { path: { taskId } }, signal: controller.signal });
        if (controller.signal.aborted) return;
        const loaded = result.data;
        if (loaded) {
          setDetail((current) => current?.task.id === loaded.task.id && current.task.version > loaded.task.version ? current : loaded);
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

  const loadedTaskId = detail?.task.id;
  useEffect(() => {
    setJournalLinks([]);
    if (loadedTaskId !== taskId.toLowerCase()) return;
    const controller = new AbortController();
    void api.GET("/api/tasks/{taskId}/journal-links", {
      params: { path: { taskId } }, signal: controller.signal,
    }).then(({ data }) => {
      if (!controller.signal.aborted) setJournalLinks(data ?? []);
    }).catch(() => {
      if (!controller.signal.aborted) setJournalLinks([]);
    });
    return () => controller.abort();
  }, [loadedTaskId, reload, taskId]);

  async function changeStatus(task: Task, status: TaskStatus, note?: string) {
    const result = await api.POST("/api/tasks/{taskId}/status", {
      params: { path: { taskId }, header: originHeader() },
      body: { version: task.version, status, ...(note?.trim() && { note }) },
    });
    if (!result.data) {
      if ([403, 404, 409].includes(result.response.status)) refresh();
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
  const currentTopic = detail?.topicPeriods.find((period) => period.endedAt === null && period.topicId === task?.topicId);
  const canReadTopics = advisor || session?.effective.kind === "student";
  const canRequestTransfer = task && canTransferTask(task)
    && (advisor || session?.effective.kind === "student" && task.assignee.id === personId);
  const latestStatus = detail?.timeline.filter((event) => event.kind === "status_changed").at(-1);
  const latestSubmission = detail?.submissions.at(-1);
  const awaitingOnTime = task?.confirmation !== "declined" && task?.status === "pending_review"
    && latestSubmission?.onTime === true && latestSubmission.submittedAt === latestStatus?.occurredAt;
  useDetailBreadcrumb(task?.title);
  return (
    <PageLayout title={task?.title ?? "任务详情"} bordered={false} actions={
      <div className="lt-row">
        {task?.permissions.edit && <Button variant="outline" onClick={() => setDialog({ kind: "edit" })}>编辑任务</Button>}
        {task?.permissions.editTopic && <Button variant="outline"
          onClick={() => setDialog({ kind: "topic", task, currentTitle: currentTopic?.topicTitle })}>调整课题归属</Button>}
        {task && canRequestTransfer && <Button variant="outline"
          onClick={() => setDialog({ kind: "transfer", task })}>转入协作课题</Button>}
        {task && <TaskConfirmation task={task}
          onSaved={() => { refresh(); toast.success({ title: "任务确认已处理" }); }}
          onConflict={(message) => { refresh(); toast.error({ title: message }); }} />}
        {task && <TaskDisposition key={task.id} task={task} onChanged={refresh} />}
        {manager && task && task.permissions.transitions.length > 0 && (
          <Button tone="accent" variant="solid" onClick={() => setDialog({ kind: "status" })}>更改状态</Button>
        )}
        {!manager && task?.permissions.transitions.map((status) => (
          <Button key={status} disabled={saving} tone="accent" variant={status === "pending_review" ? "solid" : "outline"}
            onClick={() => void runStudentAction(task, status)}>
            {studentAction(task.status, status)}
          </Button>
        ))}
      </div>
    }>
      <div className="lt-stack" ref={content}>
        {error && <Alert tone="error" title={error} />}
        {!detail ? !error && <Spinner label="加载任务" /> : (
          <>
            <PropertyList>
              <PropertyItem label="状态">
                <TaskState task={detail.task} showConfirmation={false} awaitingOnTime={awaitingOnTime} />
              </PropertyItem>
              {detail.task.disposition.state !== "active" && <PropertyItem label="保留的执行状态">
                {statusLabels[detail.task.status]}
              </PropertyItem>}
              <PropertyItem label="确认状态">{confirmationLabels[detail.task.confirmation]}</PropertyItem>
              <PropertyItem label="执行人">
                <StudentProfileCard personId={detail.task.assignee.id} name={detail.task.assignee.name} />
              </PropertyItem>
              {canReadTopics && <PropertyItem label="课题">
                {currentTopic ? <RouteLink to="/topics/$topicId" params={{ topicId: currentTopic.topicId }}>{currentTopic.topicTitle}</RouteLink> : "独立任务"}
              </PropertyItem>}
              <PropertyItem label="创建人">
                <StudentProfileCard personId={detail.task.createdBy.id} name={detail.task.createdBy.name} />
              </PropertyItem>
              {journalLinks.length > 0 && <PropertyItem label="关联实验日志">
                <InlineList>
                  {journalLinks.map(({ studentId, date }) => <RouteLink key={studentId + date} to="/journals" search={{ studentId, date }}>
                    实验日志 {date}
                  </RouteLink>)}
                </InlineList>
              </PropertyItem>}
              <PropertyItem label="优先级">{priorityLabels[detail.task.priority]}</PropertyItem>
              <PropertyItem label="原定截止日期">{detail.task.originalDueDate ?? "—"}</PropertyItem>
              <PropertyItem label="截止日期">{detail.task.dueDate ?? "—"}</PropertyItem>
              {detail.task.completedAt && (
                <PropertyItem label="完成时间">{new Date(detail.task.completedAt).toLocaleString("zh-CN")}</PropertyItem>
              )}
              {detail.task.description && (
                <PropertyItem label="说明"><Text style={{ whiteSpace: "pre-wrap" }}>{detail.task.description}</Text></PropertyItem>
              )}
              {detail.task.expectedOutcome && (
                <PropertyItem label="预期成果"><Text style={{ whiteSpace: "pre-wrap" }}>{detail.task.expectedOutcome}</Text></PropertyItem>
              )}
            </PropertyList>
            <TaskDispositionLinks detail={detail} />
            <TaskHandoff detail={detail} manager={manager}
              isExecutingStudent={detail.task.confirmation !== "declined" && session?.effective.kind === "student"
                && session.effective.personId === detail.task.assignee.id}
              onSave={(next, message) => { setDetail(next); setError(""); toast.success({ title: message }); }}
              onConflict={(message) => { toast.error({ title: message }); refresh(); }} />
            {canReadTopics && personId && <TopicTransferRequests key={`${personId}:${taskId}`} taskId={detail.task.id}
              advisor={advisor} personId={personId} revision={reload} onChanged={refresh} />}
            <TaskMaterialsPanel taskId={taskId} taskVersion={detail.task.version} refreshTask={refresh} />
            <TaskSubmissions submissions={detail.submissions} />
            {detail.topicPeriods.length > 0 && <section aria-label="课题归属历史">
              <Title level={3}>课题归属历史</Title>
              <Timeline timeWidth="10em" items={detail.topicPeriods.map((period) => ({
                key: period.startedAt,
                time: new Date(period.startedAt).toLocaleString("zh-CN"),
                title: <RouteLink to="/topics/$topicId" params={{ topicId: period.topicId }}>{period.topicTitle}</RouteLink>,
                content: <>
                  <p>关联人 <StudentProfileCard personId={period.startedBy.id} name={period.startedBy.name} /></p>
                  {period.endedAt && period.endedBy && <p>
                    结束于 {new Date(period.endedAt).toLocaleString("zh-CN")} · 操作人{" "}
                    <StudentProfileCard personId={period.endedBy.id} name={period.endedBy.name} />
                  </p>}
                </>,
              }))} />
            </section>}
            <section aria-label="时间线">
              <Title level={3}>时间线</Title>
              <Timeline timeWidth="10em" items={detail.timeline.map((event) => ({
                key: event.id,
                id: `event-${event.id}`,
                time: new Date(event.occurredAt).toLocaleString("zh-CN"),
                title: eventTitle(event),
                content: (
                  <div className="lt-stack lt-stack--sm">
                    <Text muted>
                      <StudentProfileCard personId={event.actor.id} name={event.actor.name} />
                      {event.assignee.id !== detail.task.assignee.id && (
                        <>
                          {" · 执行人 "}
                          <StudentProfileCard personId={event.assignee.id} name={event.assignee.name} />
                        </>
                      )}
                    </Text>
                    {event.deadline && <Text>申请改至 {event.deadline.requestedDueDate} · 截止日期 {event.deadline.beforeDueDate ?? "未设置"} → {event.deadline.afterDueDate ?? "未设置"}</Text>}
                    {event.disposition?.reviewOn && <Text>复查日期 {event.disposition.reviewOn}</Text>}
                    {event.reassignment && (
                      <Text>
                        <StudentProfileCard
                          personId={event.reassignment.previousAssignee.id}
                          name={event.reassignment.previousAssignee.name}
                        />
                        {" → "}
                        <StudentProfileCard
                          personId={event.reassignment.newAssignee.id}
                          name={event.reassignment.newAssignee.name}
                        />
                        {event.reassignment.closedRequestId && " · 待审改期因转派结束"}
                      </Text>
                    )}
                    {event.note && <Text style={{ whiteSpace: "pre-wrap" }}>{event.note}</Text>}
                  </div>
                ),
              }))} />
            </section>
          </>
        )}
      </div>
      {task && dialog?.kind === "edit" && <EditTaskDialog task={task} close={() => setDialog(undefined)} save={async (draft) => {
        const { dueDate, ...editable } = draft;
        const result = await api.PATCH("/api/tasks/{taskId}", {
          params: { path: { taskId }, header: originHeader() },
          body: { ...editable, version: task.version, ...(task.permissions.editDueDate && { dueDate }) },
        });
        if (!result.data) {
          if ([403, 404, 409].includes(result.response.status)) refresh();
          throw new Error(errorMessage(result.error, "无法保存任务"));
        }
        setDetail(result.data);
        toast.success({ title: "任务已保存" });
      }} />}
      {task && dialog?.kind === "status" && (
        <StatusDialog task={task} close={() => setDialog(undefined)} save={(status, note) => changeStatus(task, status, note)} />
      )}
      {canRequestTransfer && dialog?.kind === "transfer" && dialog.task.id === taskId.toLowerCase() && (
        <TopicTransfer key={personId} tasks={[dialog.task]} advisor={advisor} initialTopicId={dialog.topicId}
          close={() => setDialog(undefined)} onChanged={refresh} />
      )}
      {task?.permissions.editTopic && dialog?.kind === "topic" && dialog.task.id === taskId.toLowerCase() && (
        <TaskTopicEditor task={dialog.task} currentTitle={dialog.currentTitle}
          close={() => setDialog((current) => current?.kind === "topic" ? undefined : current)}
          save={async (topicId) => {
            const result = await api.POST("/api/tasks/{taskId}/topic", {
              params: { path: { taskId: dialog.task.id }, header: originHeader() },
              body: { version: dialog.task.version, topicId },
            });
            if (result.response.status === 409 && result.error?.code === "STALE_VERSION") {
              setDialog(undefined);
              setDetail(undefined);
              toast.error({ title: "任务已更新，请重新选择课题归属" });
              refresh();
              return;
            }
            if (topicId && result.error?.code === "TASK_TOPIC_SCOPE_CONFIRMATION_REQUIRED") {
              setDialog({ kind: "transfer", task: dialog.task, topicId });
              return;
            }
            if (!result.data) {
              throw new Error(errorMessage(result.error, "无法调整课题归属"));
            }
            setDetail(result.data);
            toast.success({ title: "课题归属已保存" });
          }} />
      )}
    </PageLayout>
  );
}

function TaskTopicEditor({ task, currentTitle, close, save }: {
  task: Task;
  currentTitle?: string;
  close: () => void;
  save: (topicId: string | null) => Promise<void>;
}) {
  const result = useTaskTopics(true, task.assignee.id);
  const [selected, setSelected] = useState(task.topicId);
  const topics: Array<{ id: string; title: string }> = result?.topics?.filter((topic) => topic.state === "active") ?? [];
  if (task.topicId && currentTitle && !topics.some((topic) => topic.id === task.topicId)) {
    topics.push({ id: task.topicId, title: currentTitle });
  }
  return <TaskDialog title="调整课题归属" submitLabel="保存" close={close} save={() => save(selected)}>
    {result?.error && <Alert tone="error" title={result.error} />}
    <TaskTopicField topics={topics} value={selected} onChange={setSelected} loading={false} />
  </TaskDialog>;
}

function TaskSubmissions({ submissions }: { submissions: TaskDetail["submissions"] }) {
  if (!submissions.length) return null;
  return (
    <section aria-label="提交记录">
      <Title level={3}>提交记录</Title>
      <Timeline timeWidth="10em" items={submissions.map((submission, index) => ({
        key: index,
        time: new Date(submission.submittedAt).toLocaleString("zh-CN"),
        title: submission.onTime === true ? "按期提交" : submission.onTime === false ? "逾期提交" : "提交验收",
        content: (
          <PropertyList>
            <PropertyItem label="提交时截止日期">{submission.dueAtSubmission ?? "—"}</PropertyItem>
            {submission.acceptedAt && <PropertyItem label="验收时间">
              <time dateTime={submission.acceptedAt}>{new Date(submission.acceptedAt).toLocaleString("zh-CN")}</time>
            </PropertyItem>}
          </PropertyList>
        ),
      }))} />
    </section>
  );
}

function EditTaskDialog({ task, close, save }: { task: Task; close: () => void; save: (draft: TaskDraft) => Promise<void> }) {
  const [draft, setDraft] = useState<TaskDraft>({
    title: task.title,
    description: task.description,
    expectedOutcome: task.expectedOutcome,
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
