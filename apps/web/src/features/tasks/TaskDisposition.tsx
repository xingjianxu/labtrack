import { useEffect, useState } from "react";
import {
  Alert, Button, DatePicker, Form, InlineList, Input, Link, PropertyItem, PropertyList,
  Select, Spinner, Text, useToast,
} from "@bixlab/mtone";
import type { components } from "@labtrack/api-client";
import { api, errorMessage, originHeader } from "../../lib/api";
import { planWeek } from "../planning/queries";
import { TaskDialog } from "./TaskDialog";
import type { Task, TaskDetail } from "./TaskFields";

type Action = components["schemas"]["TaskDispositionAction"];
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
  merge: "继续推进目标任务。来源任务保留原材料、讨论和提交记录。",
  to_plan: "从当前任务安排中移除，转入执行人的个人周计划。原材料仍在任务详情中。",
};

export function TaskDisposition({ task, onSaved }: { task: Task; onSaved: () => void }) {
  const [open, setOpen] = useState(false);
  if (!task.permissions.dispositionActions.length) return null;
  return <>
    <Button variant="outline" onClick={() => setOpen(true)}>处置任务</Button>
    {open && <DispositionDialog taskId={task.id} close={() => setOpen(false)} onSaved={onSaved} />}
  </>;
}

function DispositionDialog({ taskId, close, onSaved }: { taskId: string; close: () => void; onSaved: () => void }) {
  const toast = useToast();
  const [snapshot, setSnapshot] = useState<{ detail: TaskDetail; materials: Materials }>();
  const [loadError, setLoadError] = useState("");
  const [reload, setReload] = useState(0);
  const [selection, setSelection] = useState<Action>();
  const [targetTaskId, setTargetTaskId] = useState<string | null>(null);
  const [reviewOn, setReviewOn] = useState("");
  const [weekStart, setWeekStart] = useState<string>();
  const [note, setNote] = useState("");
  const [candidates, setCandidates] = useState<Task[]>();
  const [targetError, setTargetError] = useState("");
  const task = snapshot?.detail.task;
  const actions = task?.permissions.dispositionActions ?? [];
  const action = selection && actions.includes(selection) ? selection : actions[0];
  const pending = snapshot?.detail.pendingDeadlineRequest;
  const requiresDeadlineDecision = pending && action && action !== "pause" && action !== "resume";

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
    setTargetError("");
    void api.GET("/api/tasks", { signal }).then(({ data, error }) => {
      if (signal.aborted) return;
      if (data) setCandidates(data);
      else setTargetError(errorMessage(error, "无法读取合并目标"));
    }).catch(() => { if (!signal.aborted) setTargetError("无法读取合并目标"); });
    return () => controller.abort();
  }, [action, taskId, reload]);

  const mergeTargets = (candidates ?? []).filter((target) => task
    && target.id !== task.id && target.status !== "completed" && target.confirmation !== "declined"
    && target.disposition.state === "active" && target.topicId === task.topicId
    && (task.topicId !== null || target.assignee.id === task.assignee.id));

  async function save() {
    if (!task || !action) throw new Error("当前任务无法处置");
    const body: components["schemas"]["TaskDispositionRequest"] = { version: task.version, action, note };
    if (action === "stop" && !note.trim()) throw new Error("请填写终止原因");
    if (action === "pause") {
      if (!reviewOn) throw new Error("请选择复查日期");
      body.reviewOn = reviewOn;
    }
    if (action === "merge") {
      if (!targetTaskId || !mergeTargets.some((target) => target.id === targetTaskId)) throw new Error("请选择合并目标");
      body.targetTaskId = targetTaskId;
    }
    if (action === "to_plan") {
      if (!weekStart) throw new Error("请选择计划周");
      body.weekStart = weekStart;
    }
    const response = await api.POST("/api/tasks/{taskId}/disposition", {
      params: { path: { taskId }, header: originHeader() }, body,
    });
    if (!response.data) {
      if (response.error?.code === "STALE_VERSION") setReload((value) => value + 1);
      throw new Error(errorMessage(response.error, "无法处置任务"));
    }
    toast.success({ title: `已${dispositionActionLabels[action]}` });
    onSaved();
  }

  return <TaskDialog title="处置任务" submitLabel={action ? `确认${dispositionActionLabels[action]}` : "确认"}
    submitDisabled={!action} close={close} save={save}>
    {(saving) => loadError ? <>
      <Alert tone="error" title={loadError} />
      <Button onClick={() => setReload((value) => value + 1)}>重新读取任务</Button>
    </> : !snapshot ? <Spinner label="加载任务及材料" /> : <>
      <PropertyList>
        <PropertyItem label="任务">{task?.title}</PropertyItem>
        <PropertyItem label="截止日期">{task?.dueDate ?? "未设置"}</PropertyItem>
        <PropertyItem label="当前材料">
          {snapshot.materials.logs.length} 条日志 · {snapshot.materials.attachments.length} 份附件
          {(snapshot.materials.logs.length > 0 || snapshot.materials.attachments.length > 0) && <InlineList>
            {snapshot.materials.logs.map((log) => <Link key={log.id} href={`/tasks/${taskId}#log-${log.id}`} onClick={close}>
              日志 {new Date(log.createdAt).toLocaleDateString("zh-CN")} · v{log.version}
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
        <Select label="处置方式" value={action} disabled={saving} onValueChange={(value) => setSelection(value as Action)}
          options={actions.map((value) => ({ value, label: dispositionActionLabels[value] }))} />
      </Form.Item> : <Alert tone="info" title="当前任务已无法处置" />}
      {action && <Text>{impact[action]}</Text>}
      {requiresDeadlineDecision && <Alert tone="warning" title="请先处理待审改期申请" />}
      {action === "pause" && <Form.Item label="复查日期" required>
        <DatePicker label="复查日期" value={reviewOn} disabled={saving} onValueChange={(date) => setReviewOn(date ?? "")} />
      </Form.Item>}
      {action === "merge" && <>
        {targetError && <Alert tone="error" title={targetError} />}
        <Form.Item label="合并目标" required>
          <Select label="合并目标" placeholder="选择同范围任务" value={targetTaskId} searchable
            disabled={saving || candidates === undefined} onValueChange={setTargetTaskId}
            options={mergeTargets.map((target) => ({ value: target.id, label: target.title }))} />
        </Form.Item>
        {candidates && mergeTargets.length === 0 && <Text muted>没有可合并的同范围任务</Text>}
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
  const planQuery = itemId && weekStart && new URLSearchParams({ studentId: assignee.id, weekStart, itemId });
  if (!reviewOn && !targetTaskId && !planQuery && !detail.mergeSources.length) return null;
  return <PropertyList>
    {reviewOn && <PropertyItem label="复查日期"><time dateTime={reviewOn}>{reviewOn}</time></PropertyItem>}
    {targetTaskId && <PropertyItem label="合并目标"><Link href={`/tasks/${targetTaskId}`}>
      {targetTitle ?? "查看合并目标"}
    </Link></PropertyItem>}
    {planQuery && <PropertyItem label="计划事项"><Link href={`/planning?${planQuery}`}>查看周计划</Link></PropertyItem>}
    {detail.mergeSources.length > 0 && <PropertyItem label="合并来源">
      <InlineList>
        {detail.mergeSources.map((source) => <Link key={source.id} href={`/tasks/${source.id}`}>{source.title}</Link>)}
      </InlineList>
    </PropertyItem>}
  </PropertyList>;
}
