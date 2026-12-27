import { beijingDate } from "../../lib/business-time";
import { useEffect, useState } from "react";
import {
  Alert, Button, DatePicker, Form, InlineList, Input, Link, Pagination, PropertyItem, PropertyList,
  Select, Spinner, Text, useToast,
} from "@bixlab/mtone";
import { createLink } from "@tanstack/react-router";
import type { components } from "@labtrack/api-client";
import { api, errorMessage, originHeader } from "../../lib/api";
import { useSession } from "../auth/session";
import { StudentProfileCard } from "../people/StudentDirectory";
import { planWeek } from "../planning/queries";
import { TaskDialog } from "./TaskDialog";
import { TaskState, type Task, type TaskDetail, type TaskSummary } from "./TaskFields";

const RouteLink = createLink(Link);

type Action = components["schemas"]["TaskDispositionAction"];
type Choice = components["schemas"]["TaskChoice"];
const mergePageSize = 10;
type Materials = components["schemas"]["TaskMaterials"];

export const dispositionActionLabels: Record<Action, string> = {
  pause: "暂缓",
  resume: "恢复",
  stop: "终止",
  merge: "合并",
  to_plan: "转周计划",
};

const impact: Record<Action, string> = {
  pause: "暂缓期间停止任务流转和材料修改。截止日期与待审改期继续保留。",
  resume: "按原执行状态和截止日期继续。待审改期仍可办理。",
  stop: "从当前安排中移除任务，保留原状态、提交和材料。",
  merge: "继续推进目标任务。来源任务保留原材料和提交记录。",
  to_plan: "从当前任务安排中移除，转入执行人的个人周计划。原材料仍在任务详情中。",
};

export function TaskDisposition({ task, onChanged, compact = false }: {
  task: Pick<TaskSummary, "id" | "permissions">;
  onChanged: () => void;
  compact?: boolean;
}) {
  const { session } = useSession();
  const actor = session?.effective;
  const [openedBy, setOpenedBy] = useState<string>();
  if (actor?.kind !== "advisor" || !task.permissions.dispositionActions.length) return null;
  return <>
    <Button size={compact ? "sm" : undefined} variant={compact ? "ghost" : "outline"}
      tone={compact ? "accent" : undefined} aria-label="处置任务" onClick={() => setOpenedBy(actor.accountId)}>
      {compact ? "处置" : "处置任务"}
    </Button>
    {openedBy === actor.accountId && <DispositionDialog taskId={task.id}
      close={() => setOpenedBy(undefined)} onChanged={onChanged} />}
  </>;
}

function eligibleTarget(source: Task, target: Task) {
  return target.id !== source.id && target.status !== "completed" && target.confirmation !== "declined"
    && target.disposition.state === "active" && target.topicId === source.topicId
    && (source.topicId !== null || target.assignee.id === source.assignee.id);
}

function targetOption(task: Choice) {
  if (!task.sameTitle) return { value: task.id, label: task.title };
  const date = task.dueDate ? `截止 ${task.dueDate}` : "未设截止日";
  const suffix = task.sameLabel ? ` · ${task.id.slice(0, 8)}` : "";
  return { value: task.id, label: `${task.title} · ${task.assigneeName} · ${date}${suffix}` };
}

function TaskIdentity({ detail, link }: { detail: TaskDetail; link?: boolean }) {
  const { task, topicPeriods } = detail;
  const topic = topicPeriods.find(({ endedAt, topicId }) => endedAt === null && topicId === task.topicId);
  return <>
    <PropertyItem label={link ? "目标任务" : "任务"}>
      {link ? <Link href={`/tasks/${task.id}`} target="_blank" rel="noreferrer">{task.title}</Link> : task.title}
    </PropertyItem>
    <PropertyItem label="执行人"><StudentProfileCard personId={task.assignee.id} name={task.assignee.name} /></PropertyItem>
    <PropertyItem label="当前状态"><TaskState task={task} showConfirmation={false} /></PropertyItem>
    <PropertyItem label="课题">{topic?.topicTitle ?? "独立任务"}</PropertyItem>
    <PropertyItem label="截止日期">{task.dueDate ?? "未设置"}</PropertyItem>
  </>;
}

function DispositionDialog({ taskId, close, onChanged }: { taskId: string; close: () => void; onChanged: () => void }) {
  const toast = useToast();
  const [snapshot, setSnapshot] = useState<{ detail: TaskDetail; materials: Materials }>();
  const [loadError, setLoadError] = useState("");
  const [reload, setReload] = useState(0);
  const [selection, setSelection] = useState<Action>();
  const [targetTaskId, setTargetTaskId] = useState<string | null>(null);
  const [reviewOn, setReviewOn] = useState("");
  const [weekStart, setWeekStart] = useState<string>();
  const [note, setNote] = useState("");
  const [candidates, setCandidates] = useState<{ items: Choice[]; total: number }>();
  const [candidatePage, setCandidatePage] = useState(1);
  const [candidateSearch, setCandidateSearch] = useState("");
  const [targetOptionValue, setTargetOptionValue] = useState<{ value: string; label: string }>();
  const [candidateError, setCandidateError] = useState("");
  const [targetCheck, setTargetCheck] = useState<{ id: string; detail?: TaskDetail; error?: string }>();
  const task = snapshot?.detail.task;
  const actions = task?.permissions.dispositionActions ?? [];
  const action = selection && actions.includes(selection) ? selection : undefined;
  const pending = snapshot?.detail.pendingDeadlineRequest;
  const requiresDeadlineDecision = pending && action && action !== "pause" && action !== "resume";
  const checkedTarget = targetCheck?.id === targetTaskId ? targetCheck : undefined;
  const target = checkedTarget?.detail;
  const targetUsable = task && target && eligibleTarget(task, target.task);
  const targetPending = target?.pendingDeadlineRequest;

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    const params = { path: { taskId } };
    setSnapshot(undefined);
    setLoadError("");
    void Promise.all([
      api.GET("/api/tasks/{taskId}", { params, signal }),
      api.GET("/api/tasks/{taskId}/materials", { params, signal }),
    ]).then(([detail, materials]) => {
      if (signal.aborted) return;
      if (!detail.data || !materials.data) {
        setLoadError(errorMessage(detail.error ?? materials.error, "无法读取当前任务及材料"));
      } else if (detail.data.task.version !== materials.data.taskVersion) {
        setLoadError("任务已更新，请重新查看处置影响");
      } else {
        setSnapshot({ detail: detail.data, materials: materials.data });
      }
    }).catch(() => { if (!signal.aborted) setLoadError("无法读取当前任务及材料"); });
    return () => controller.abort();
  }, [taskId, reload]);

  useEffect(() => {
    if (action !== "merge") return;
    const controller = new AbortController();
    const { signal } = controller;
    setCandidates(undefined);
    setCandidateError("");
    void api.GET("/api/tasks/{taskId}/merge-candidates", { params: {
      path: { taskId },
      query: { q: candidateSearch, offset: (candidatePage - 1) * mergePageSize, limit: mergePageSize, includePendingDeadline: true },
    }, signal }).then(({ data, error }) => {
      if (signal.aborted) return;
      if (data) setCandidates(data);
      else setCandidateError(errorMessage(error, "无法读取合并目标"));
    }).catch(() => { if (!signal.aborted) setCandidateError("无法读取合并目标"); });
    return () => controller.abort();
  }, [action, taskId, reload, candidateSearch, candidatePage]);

  useEffect(() => {
    if (action !== "merge" || !targetTaskId) return;
    const controller = new AbortController();
    const { signal } = controller;
    void api.GET("/api/tasks/{taskId}", { params: { path: { taskId: targetTaskId } }, signal })
      .then(({ data, error }) => {
        if (signal.aborted) return;
        if (data) setTargetCheck({ id: targetTaskId, detail: data });
        else setTargetCheck({ id: targetTaskId, error: errorMessage(error, "无法读取合并目标") });
      }).catch(() => { if (!signal.aborted) setTargetCheck({ id: targetTaskId, error: "无法读取合并目标" }); });
    return () => controller.abort();
  }, [action, targetTaskId]);

  const options = (candidates?.items ?? []).map(targetOption);
  if (targetOptionValue && !options.some(({ value }) => value === targetOptionValue.value)) options.push(targetOptionValue);

  async function save() {
    if (!task || !action) throw new Error("当前任务无法处置");
    if (requiresDeadlineDecision) throw new Error("请先处理来源任务的待审改期");
    const body: components["schemas"]["TaskDispositionRequest"] = { version: task.version, action, note };
    if (action === "stop" && !note.trim()) throw new Error("请填写终止原因");
    if (action === "pause") {
      if (!reviewOn) throw new Error("请选择复查日期");
      body.reviewOn = reviewOn;
    }
    if (action === "merge") {
      if (!target || !targetUsable) throw new Error("请查看仍需推进的合并目标");
      if (targetPending) throw new Error("请先处理目标任务的待审改期");
      body.targetTaskId = target.task.id;
      body.targetVersion = target.task.version;
    }
    if (action === "to_plan") {
      if (!weekStart) throw new Error("请选择计划周");
      body.weekStart = weekStart;
    }
    const response = await api.POST("/api/tasks/{taskId}/disposition", {
      params: { path: { taskId }, header: originHeader() }, body,
    });
    if (!response.data) {
      const stale = response.error?.code === "STALE_VERSION";
      if (stale || [401, 403, 404].includes(response.response.status)) {
        toast.error({ title: stale ? "任务已更新，请重新查看并选择处置" : errorMessage(response.error, "无法处置任务") });
        onChanged();
        return;
      }
      throw new Error(errorMessage(response.error, "无法处置任务"));
    }
    toast.success({ title: `已${dispositionActionLabels[action]}` });
    onChanged();
  }

  return <TaskDialog title="处置任务" submitLabel={action ? `确认${dispositionActionLabels[action]}` : "确认"}
    submitDisabled={!action || !!requiresDeadlineDecision || (action === "merge" && (!targetUsable || !!targetPending))}
    close={close} save={save}>
    {(saving) => loadError ? <>
      <Alert tone="error" title={loadError} />
      <Button onClick={() => setReload((value) => value + 1)}>重新读取任务</Button>
    </> : !snapshot ? <Spinner label="加载任务及材料" /> : <>
      <PropertyList>
        <TaskIdentity detail={snapshot.detail} />
        <PropertyItem label="当前材料">
          {snapshot.materials.logs.length} 条日志 · {snapshot.materials.attachments.length} 份附件
          {(snapshot.materials.logs.length > 0 || snapshot.materials.attachments.length > 0) && <InlineList>
            {snapshot.materials.logs.map((log) => <Link key={log.id} href={`/tasks/${taskId}#log-${log.id}`} onClick={close}>
              日志 {beijingDate(log.createdAt)} · v{log.version}
            </Link>)}
            {snapshot.materials.attachments.map(({ file }) => <Link key={file.id} href={`/api/files/${file.id}`}>
              {file.filename}
            </Link>)}
          </InlineList>}
        </PropertyItem>
        {pending && <PropertyItem label="待审改期">申请改至 {pending.requestedDueDate}
          {pending.note && <Text>{pending.note}</Text>}
        </PropertyItem>}
      </PropertyList>
      {actions.length > 0 ? <Form.Item label="处置方式" required>
        <Select label="处置方式" placeholder="选择处置方式" value={action} disabled={saving} onValueChange={(value) => {
          setSelection(value as Action);
          setTargetTaskId(null);
          setTargetCheck(undefined);
          setTargetOptionValue(undefined);
          setCandidatePage(1);
          setCandidateSearch("");
        }}
          options={actions.map((value) => ({ value, label: dispositionActionLabels[value] }))} />
      </Form.Item> : <Alert tone="info" title="当前任务已无法处置" />}
      {action && <Text>{impact[action]}</Text>}
      {requiresDeadlineDecision && <Alert tone="warning" title="请先处理来源任务的待审改期" />}
      {action === "pause" && <Form.Item label="复查日期" required>
        <DatePicker label="复查日期" value={reviewOn} disabled={saving} onValueChange={(date) => setReviewOn(date ?? "")} />
      </Form.Item>}
      {action === "merge" && <>
        {candidateError && <Alert tone="error" title={candidateError} />}
        <Input.Search aria-label="搜索合并目标" placeholder="搜索任务标题" maxLength={200}
          value={candidateSearch} onChange={(event) => {
            setCandidateSearch(event.target.value);
            setCandidatePage(1);
          }} />
        <Form.Item label="合并目标" required>
          <Select label="合并目标" placeholder="选择同范围任务" value={targetTaskId} searchable
            disabled={saving || candidates === undefined} onValueChange={(id) => {
              if (id === targetTaskId) return;
              setTargetTaskId(id);
              setTargetOptionValue(options.find(({ value }) => value === id));
              setTargetCheck(undefined);
            }} options={options} />
        </Form.Item>
        {candidates && candidates.total > mergePageSize && <Pagination
          size="sm" total={candidates.total} page={candidatePage} pageSize={mergePageSize} onPageChange={setCandidatePage} />}
        {candidates?.total === 0 && <Text muted>没有可合并的同范围任务</Text>}
        {targetTaskId && !checkedTarget && <Spinner label="加载目标任务" />}
        {checkedTarget?.error && <Alert tone="error" title={checkedTarget.error} />}
        {target && <section className="lt-stack lt-stack--sm" aria-label="目标任务详情">
          <PropertyList>
            <TaskIdentity detail={target} link />
            {targetPending && <PropertyItem label="目标待审改期">申请改至 {targetPending.requestedDueDate}</PropertyItem>}
          </PropertyList>
          {targetPending && <Alert tone="warning" title="请先处理目标任务的待审改期" />}
          {!targetUsable && <Alert tone="warning" title="目标任务已无法合并，请重新选择" />}
        </section>}
      </>}
      {action === "to_plan" && <Form.Item label="计划周" required>
        <DatePicker label="计划周" value={weekStart ?? ""} disabled={saving} onValueChange={(date) => setWeekStart(planWeek(date))} />
      </Form.Item>}
      {action && <Form.Item label={action === "stop" ? "终止原因" : "备注"} required={action === "stop"}>
        <Input.TextArea aria-label={action === "stop" ? "终止原因" : "备注"} value={note} maxLength={4000} disabled={saving}
          onChange={(event) => setNote(event.target.value)} />
      </Form.Item>}
    </>}
  </TaskDialog>;
}

export function TaskDispositionLinks({ detail }: { detail: TaskDetail }) {
  const { disposition, assignee } = detail.task;
  const { itemId, weekStart, targetTaskId, targetTitle, reviewOn } = disposition;
  const planQuery = itemId && weekStart && { studentId: assignee.id, weekStart, itemId };
  if (!reviewOn && !targetTaskId && !planQuery && !detail.mergeSources.length) return null;
  return <PropertyList>
    {reviewOn && <PropertyItem label="复查日期"><time dateTime={reviewOn}>{reviewOn}</time></PropertyItem>}
    {targetTaskId && <PropertyItem label="合并目标"><RouteLink to="/tasks/$taskId" params={{ taskId: targetTaskId }}>
      {targetTitle ?? "查看合并目标"}
    </RouteLink></PropertyItem>}
    {planQuery && <PropertyItem label="计划事项"><RouteLink to="/planning" search={planQuery}>查看周计划</RouteLink></PropertyItem>}
    {detail.mergeSources.length > 0 && <PropertyItem label="合并来源">
      <InlineList>
        {detail.mergeSources.map((source) => <RouteLink key={source.id} to="/tasks/$taskId" params={{ taskId: source.id }}>{source.title}</RouteLink>)}
      </InlineList>
    </PropertyItem>}
  </PropertyList>;
}
