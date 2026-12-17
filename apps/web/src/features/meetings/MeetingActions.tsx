import { useEffect, useRef, useState } from "react";
import { Alert, Button, Card, DatePicker, Empty, Form, Input, Link, Select, Spinner, Tag, Text } from "@bixlab/mtone";
import type { components } from "@labtrack/api-client";
import { api, errorCode, errorMessage, originHeader } from "../../lib/api";
import { useRoute } from "../../lib/navigation";
import { StudentProfileCard } from "../people/StudentDirectory";
import { listStudentCandidates } from "../people/queries";
import { TaskDialog } from "../tasks/TaskDialog";
import {
  TaskFields, TaskTopicField, confirmationLabels, dispositionLabels, emptyTask, statusLabels, type Task,
} from "../tasks/TaskFields";
import { listTopics, type Topic } from "../topics/queries";
import type { PresentationDetail } from "./queries";

type Decision = components["schemas"]["MeetingDecision"];
type Action = components["schemas"]["MeetingDecisionAction"];
type Command = Omit<components["schemas"]["MeetingDecisionInput"], "requestId">;
type Guidance = Pick<components["schemas"]["Guidance"], "id" | "question" | "createdAt">;

const guidanceTime = new Intl.DateTimeFormat("zh-CN", {
  timeZone: "Asia/Shanghai", dateStyle: "medium", timeStyle: "short",
});

export const meetingDecisionLabels: Record<Action, string> = {
  assign: "交办任务",
  link: "关联任务",
  confirm: "确认任务",
  confirm_and_accept: "确认并验收",
  accept: "验收任务",
  return: "退回任务",
  adjust_due_date: "调整截止日期",
  follow_up: "继续跟进",
};

function decisionOptions(items: Array<{ id: string; label: string; context: string }>) {
  const labelCounts = new Map<string, number>();
  const prefixCounts = new Map<string, number>();
  for (const { id, label } of items) {
    const prefix = id.slice(0, 8);
    labelCounts.set(label, (labelCounts.get(label) ?? 0) + 1);
    prefixCounts.set(prefix, (prefixCounts.get(prefix) ?? 0) + 1);
  }
  return items.map(({ id, label, context }) => {
    if (labelCounts.get(label) === 1) return { value: id, label };
    const prefix = id.slice(0, 8);
    const identifier = prefixCounts.get(prefix) === 1 ? prefix : id;
    return { value: id, label: `${label}（${context} · ${identifier}）` };
  });
}

function taskActions(task?: Task): Action[] {
  const actions: Action[] = ["link", "follow_up"];
  if (!task) return actions;
  if (task.permissions.confirm) actions.push("confirm");
  if (task.permissions.confirmAndAccept) actions.push("confirm_and_accept");
  if (task.permissions.transitions.includes("completed")) actions.push("accept");
  if (task.permissions.transitions.includes("returned")) actions.push("return");
  if (task.permissions.editDueDate) actions.push("adjust_due_date");
  return actions;
}

async function isCurrentTopicMember(topicId: string, studentId: string, signal?: AbortSignal) {
  const { data, error } = await api.GET("/api/topics/{topicId}/members", {
    params: { path: { topicId } }, signal,
  });
  if (!data) throw new Error(errorMessage(error, "无法读取课题成员"));
  return data.some((member) => member.id === studentId);
}

async function assignableTopics(studentId: string, signal: AbortSignal) {
  const { data, error } = await listTopics(undefined, signal);
  if (!data) throw new Error(errorMessage(error, "无法读取课题"));
  const active = data.filter((topic) => topic.state === "active");
  const topics = await Promise.all(active.map(async (topic) => {
    if (topic.ownerId === studentId) return topic;
    if (!topic.hasCollaborators) return null;
    return await isCurrentTopicMember(topic.id, studentId, signal) ? topic : null;
  }));
  return topics.filter((topic) => topic !== null);
}

export function MeetingDecisionList({ decisions }: { decisions: Decision[] }) {
  if (!decisions.length) return <Empty title="暂无组会决定" />;
  return decisions.map(({ id, taskId, decision, then, current, note, reviewOn, guidanceId }) => (
    <div key={id} className="lt-stack">
      <div className="lt-row">
        <Link href={`/tasks/${taskId}`}>{current.title}</Link>
        <Tag size="sm">{meetingDecisionLabels[decision]}</Tag>
        <Tag size="sm">{current.disposition === "active" ? statusLabels[current.status] : dispositionLabels[current.disposition]}</Tag>
        {current.confirmation !== "confirmed" && <Tag size="sm">{confirmationLabels[current.confirmation]}</Tag>}
      </div>
      <div className="lt-row">
        <Text muted>原截止日 {then.dueDate ?? "未设置"}</Text>
        <Text muted>当前截止日 {current.dueDate ?? "未设置"}</Text>
      </div>
      <div className="lt-row">
        <Text muted>原执行人</Text>
        <StudentProfileCard personId={then.assignee.id} name={then.assignee.name} label={then.assignee.name} />
        <Text muted>当前执行人</Text>
        <StudentProfileCard personId={current.assignee.id} name={current.assignee.name} />
      </div>
      {then.title !== current.title && <Text>原任务标题 {then.title}</Text>}
      {then.description && <Text>原说明 {then.description}</Text>}
      {then.expectedOutcome && <Text>原预期成果 {then.expectedOutcome}</Text>}
      {current.description !== then.description && <Text>当前说明 {current.description || "未填写"}</Text>}
      {current.expectedOutcome !== then.expectedOutcome && <Text>当前预期成果 {current.expectedOutcome || "未填写"}</Text>}
      {note && <Text>{note}</Text>}
      {(reviewOn || guidanceId) && <div className="lt-row">
        {reviewOn && <Text muted>复查日期 {reviewOn}</Text>}
        {guidanceId && <Link href={`/guidance?id=${guidanceId}`}>查看私人指导</Link>}
      </div>}
    </div>
  ));
}

export function MeetingActions({ detail, advisor, onSaved }: {
  detail: PresentationDetail;
  advisor: boolean;
  onSaved: () => void;
}) {
  const { hash } = useRoute();
  const [decisions, setDecisions] = useState<Decision[]>();
  const [loadError, setLoadError] = useState("");
  const [reload, setReload] = useState(0);
  const [mode, setMode] = useState<"assign" | "existing">();
  const [canRecord, setCanRecord] = useState(false);
  const [eligibilityError, setEligibilityError] = useState("");

  useEffect(() => {
    if (!advisor || !detail.hasEffectiveMaterial) return;
    const controller = new AbortController();
    const { signal } = controller;
    setEligibilityError("");
    setCanRecord(false);
    const meeting = api.GET("/api/meetings/{meetingId}", {
      params: { path: { meetingId: detail.meetingId } }, signal,
    });
    void Promise.all([meeting, listStudentCandidates(signal)]).then(([meeting, students]) => {
      if (signal.aborted) return;
      if (!meeting.data) {
        setEligibilityError(errorMessage(meeting.error, "无法核对组会时间"));
        return;
      }
      if (!students.data) {
        setEligibilityError(errorMessage(students.error, "无法核对汇报人的任务执行资格"));
        return;
      }
      const startsAt = Date.parse(meeting.data.heldAt ?? `${meeting.data.heldDate}T00:00:00+08:00`);
      setCanRecord(startsAt <= Date.now() && students.data.some((student) => student.id === detail.presenterId));
    }).catch(() => { if (!signal.aborted) setEligibilityError("无法核对组会及汇报人的交办资格"); });
    return () => controller.abort();
  }, [advisor, detail.hasEffectiveMaterial, detail.meetingId, detail.presenterId, reload]);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    const fail = (message: string) => {
      if (!signal.aborted) {
        setDecisions(undefined);
        setLoadError(message);
      }
    };
    setLoadError("");
    void api.GET("/api/presentations/{presentationId}/decisions", {
      params: { path: { presentationId: detail.id } }, signal,
    }).then(({ data, error }) => {
      if (signal.aborted) return;
      if (data) setDecisions(data);
      else fail(errorMessage(error, "无法读取组会决定"));
    }).catch(() => fail("无法读取组会决定"));
    return () => controller.abort();
  }, [detail.id, reload]);

  const historyLoaded = decisions !== undefined;
  useEffect(() => {
    if (hash === "#meeting-decisions") document.getElementById("meeting-decisions")?.scrollIntoView();
  }, [hash, historyLoaded]);

  return <section id="meeting-decisions" aria-label="组会决定">
    <Card title="组会决定">
      <div className="lt-stack">
        {advisor && detail.hasEffectiveMaterial && canRecord && decisions && <div className="lt-row">
          <Button tone="accent" onClick={() => setMode("assign")}>交办任务</Button>
          <Button variant="outline" onClick={() => setMode("existing")}>记录决定</Button>
        </div>}
        {eligibilityError && <Alert tone="error" title={eligibilityError} action={
          <Button size="sm" onClick={() => setReload((count) => count + 1)}>重试</Button>
        } />}
        {loadError ? <Alert tone="error" title={loadError} action={
          <Button size="sm" onClick={() => setReload((count) => count + 1)}>重试</Button>
        } /> : decisions ? <MeetingDecisionList decisions={decisions} /> : <Spinner label="加载组会决定" />}
      </div>
    </Card>
    {mode && <DecisionDialog key={mode} detail={detail} mode={mode} close={() => setMode(undefined)}
      saved={(decision) => {
        setDecisions((list) => {
          const updated = (list ?? []).map((item) => item.id === decision.id ? decision
            : item.taskId === decision.taskId ? { ...item, current: decision.current } : item);
          return updated.some((item) => item.id === decision.id) ? updated : [...updated, decision];
        });
        setReload((count) => count + 1);
        onSaved();
      }} />}
  </section>;
}

async function tasksForStudent(studentId: string, signal?: AbortSignal) {
  const { data, error } = await api.GET("/api/tasks", { signal });
  if (!data) throw new Error(errorMessage(error, "无法读取已有任务"));
  const assigned = data.filter(({ assignee }) => assignee.id === studentId);
  const topicIds = new Set(assigned.flatMap(({ topicId }) => topicId ? [topicId] : []));
  const memberships = await Promise.all([...topicIds].map(async (topicId) => (
    await isCurrentTopicMember(topicId, studentId, signal) ? topicId : null
  )));
  const accessible = new Set(memberships);
  return assigned.filter(({ topicId }) => !topicId || accessible.has(topicId));
}

function DecisionDialog({ detail, mode, close, saved }: {
  detail: PresentationDetail;
  mode: "assign" | "existing";
  close: () => void;
  saved: (decision: Decision) => void;
}) {
  const { id: presentationId, presenterId, presenterName } = detail;
  const assigning = mode === "assign";
  const [tasks, setTasks] = useState<Task[]>();
  const [topics, setTopics] = useState<Topic[]>();
  const [guidance, setGuidance] = useState<Guidance[]>();
  const [sourceError, setSourceError] = useState("");
  const [guidanceError, setGuidanceError] = useState("");
  const [taskId, setTaskId] = useState("");
  const [action, setAction] = useState<Action>(assigning ? "assign" : "link");
  const [draft, setDraft] = useState(emptyTask);
  const [topicId, setTopicId] = useState<string | null>(null);
  const [dueDate, setDueDate] = useState("");
  const [reviewOn, setReviewOn] = useState("");
  const [note, setNote] = useState("");
  const [guidanceId, setGuidanceId] = useState("");
  const lastSubmission = useRef<{ fingerprint: string; requestId: string }>(undefined);

  const task = tasks?.find(({ id }) => id === taskId);
  const actions = taskActions(task);
  const taskOptions = decisionOptions((tasks ?? []).map(({ id, title, dueDate }) => ({
    id, label: title, context: `截止 ${dueDate ?? "未设置"}`,
  })));
  const guidanceOptions = decisionOptions((guidance ?? []).map(({ id, question, createdAt }) => ({
    id, label: question, context: guidanceTime.format(new Date(createdAt)),
  })));

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    const items = assigning
      ? assignableTopics(presenterId, signal).then((topics) => { if (!signal.aborted) setTopics(topics); })
      : tasksForStudent(presenterId, signal).then((tasks) => { if (!signal.aborted) setTasks(tasks); });
    void items.catch((failure) => {
      if (!signal.aborted) setSourceError(errorMessage(failure, assigning ? "无法读取课题" : "无法读取已有任务"));
    });
    void api.GET("/api/guidance", { params: { query: { studentId: presenterId } }, signal })
      .then(({ data, error }) => {
        if (signal.aborted) return;
        if (data) setGuidance(data);
        else setGuidanceError(errorMessage(error, "无法读取私人指导"));
      }).catch(() => { if (!signal.aborted) setGuidanceError("无法读取私人指导"); });
    return () => controller.abort();
  }, [assigning, presenterId]);

  async function save() {
    if (assigning && !draft.title.trim()) throw new Error("请填写任务标题");
    if (!assigning && (!task || !actions.includes(action))) throw new Error("请选择任务及决定");
    if (action === "follow_up" && !note.trim() && !reviewOn && !guidanceId) {
      throw new Error("请填写私人说明、复查日期或选择指导来源");
    }
    const command: Command = {
      decision: action,
      ...(assigning ? { newTask: { ...draft, topicId } } : { taskId, version: task?.version }),
      ...(action === "adjust_due_date" && { dueDate: dueDate || null }),
      ...(note.trim() && { note: note.trim() }),
      ...(reviewOn && { reviewOn }),
      ...(guidanceId && { guidanceId }),
    };
    const fingerprint = JSON.stringify(command);
    if (lastSubmission.current?.fingerprint !== fingerprint) {
      lastSubmission.current = { fingerprint, requestId: crypto.randomUUID() };
    }
    const { data, error } = await api.POST("/api/presentations/{presentationId}/decisions", {
      params: { path: { presentationId }, header: originHeader() },
      body: { ...command, requestId: lastSubmission.current.requestId },
    });
    if (!data) {
      const code = errorCode(error);
      if (code === "STALE_VERSION" || code === "MEETING_TASK_ASSIGNEE_MISMATCH") {
        setTaskId("");
        setAction("link");
        setTasks(undefined);
        setSourceError("");
        try {
          setTasks(await tasksForStudent(presenterId));
        } catch (failure) {
          setSourceError(errorMessage(failure, "无法重新读取已有任务"));
        }
        throw new Error(code === "MEETING_TASK_ASSIGNEE_MISMATCH"
          ? "汇报人已失去该任务的执行资格，请重新选择"
          : "任务已更新，请重新选择后提交");
      }
      throw new Error(errorMessage(error, "无法记录组会决定"));
    }
    saved(data);
  }

  return <TaskDialog title={assigning ? "交办任务" : "记录决定"} submitLabel={assigning ? "创建任务" : "保存决定"}
    submitDisabled={!assigning && !task} close={close} save={save}>
    {(saving) => <>
      {sourceError && <Alert tone="error" title={sourceError} />}
      {assigning ? <>
        <Form.Item label="执行人">
          <StudentProfileCard personId={presenterId} name={presenterName} />
        </Form.Item>
        <TaskTopicField topics={topics ?? []} value={topicId} onChange={setTopicId} loading={saving || !topics} />
        <TaskFields value={draft} onChange={setDraft} showDueDate />
      </> : <>
        <Form.Item label="已有任务" required>
          <Select label="已有任务" searchable value={taskId || null} disabled={saving || !tasks?.length}
            placeholder={tasks?.length === 0 ? "暂无该生当前执行的任务" : "选择任务"}
            options={taskOptions}
            onValueChange={(id) => {
              setTaskId(id ?? "");
              setDueDate(tasks?.find((item) => item.id === id)?.dueDate ?? "");
              setAction("link");
            }} />
        </Form.Item>
        {task && <Link href={`/tasks/${task.id}`} target="_blank" rel="noreferrer">查看任务详情</Link>}
        <Form.Item label="决定" required>
          <Select label="决定" value={action} disabled={saving || !task}
            options={actions.map((value) => ({ value, label: meetingDecisionLabels[value] }))}
            onValueChange={(value) => setAction(value as Action)} />
        </Form.Item>
        {action === "adjust_due_date" && <DatePicker label="新截止日期" clearable value={dueDate}
          disabled={saving} onValueChange={setDueDate} />}
      </>}
      <Form.Item label="私人说明">
        <Input.TextArea aria-label="私人说明" maxLength={4000} value={note} disabled={saving}
          onChange={(event) => setNote(event.target.value)} />
      </Form.Item>
      <DatePicker label="复查日期" clearable value={reviewOn} disabled={saving} onValueChange={setReviewOn} />
      {guidanceError && <Alert tone="error" title={guidanceError} />}
      {Boolean(guidance?.length) && <Form.Item label="私人指导来源">
        <Select label="私人指导来源" searchable disabled={saving} value={guidanceId || "none"}
          options={[{ value: "none", label: "不关联" }, ...guidanceOptions]}
          onValueChange={(id) => setGuidanceId(id === "none" ? "" : id ?? "")} />
      </Form.Item>}
    </>}
  </TaskDialog>;
}
