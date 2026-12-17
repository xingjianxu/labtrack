import { useEffect, useState } from "react";
import { Alert, Button, DatePicker, Form, Input, PropertyItem, PropertyList, Select } from "@bixlab/mtone";
import type { components } from "@labtrack/api-client";
import { api, errorMessage, originHeader } from "../../lib/api";
import { useSession } from "../auth/session";
import { StudentProfileCard } from "../people/StudentDirectory";
import { listStudentCandidates } from "../people/queries";
import { TaskDialog } from "./TaskDialog";
import { canTransferTask, type TaskDetail } from "./TaskFields";

type Action = "submit" | "approved" | "rejected" | "reassign";
const labels = { submit: "申请改期", approved: "批准改期", rejected: "驳回改期", reassign: "转派任务" };

export function TaskHandoff({ detail, manager, isExecutingStudent, onSave, onConflict }: {
  detail: TaskDetail;
  manager: boolean;
  isExecutingStudent: boolean;
  onSave: (detail: TaskDetail, message: string) => void;
  onConflict: (message: string) => void;
}) {
  const [dialog, setDialog] = useState<{ action: Action; snapshot: TaskDetail }>();
  const { task, pendingDeadlineRequest: pending } = detail;
  function button(action: Action) {
    return <Button variant="outline" onClick={() => setDialog({ action, snapshot: detail })}>{labels[action]}</Button>;
  }
  return <>
    {pending && <PropertyList>
      <PropertyItem label="待审改期">
        <StudentProfileCard personId={pending.applicant.id} name={pending.applicant.name} />
        {` 申请改至 ${pending.requestedDueDate}`}
      </PropertyItem>
      {pending.note && <PropertyItem label="申请意见">{pending.note}</PropertyItem>}
    </PropertyList>}
    <div className="lt-row">
      {pending && manager && <>{button("approved")}{button("rejected")}</>}
      {task.status !== "completed" && task.disposition.state === "active" && !pending && isExecutingStudent && button("submit")}
      {task.status !== "completed" && canTransferTask(task) && manager && button("reassign")}
    </div>
    {dialog && <HandoffDialog action={dialog.action} detail={dialog.snapshot} close={() => setDialog(undefined)}
      onSave={onSave} onConflict={(message) => { setDialog(undefined); onConflict(message); }} />}
  </>;
}

function HandoffDialog({ action, detail, close, onSave, onConflict }: {
  action: Action;
  detail: TaskDetail;
  close: () => void;
  onSave: (detail: TaskDetail, message: string) => void;
  onConflict: (message: string) => void;
}) {
  const { task, pendingDeadlineRequest: pending } = detail;
  const { session } = useSession();
  const advisor = session?.effective.kind === "advisor";
  const [date, setDate] = useState("");
  const [note, setNote] = useState("");
  const [candidates, setCandidates] = useState<components["schemas"]["PersonRef"][]>([]);
  const [candidate, setCandidate] = useState<string | null>(null);
  const [loadError, setLoadError] = useState("");
  useEffect(() => {
    if (action !== "reassign") return;
    const controller = new AbortController();
    const { signal } = controller;
    async function loadCandidates() {
      try {
        if (task.topicId) {
          const params = { path: { topicId: task.topicId } };
          const roster = advisor
            ? await api.GET("/api/topics/{topicId}/members/management", { params, signal })
            : await api.GET("/api/topics/{topicId}/members", { params, signal });
          if (signal.aborted) return;
          if (!roster.data) {
            setLoadError(errorMessage(roster.error, "无法读取课题成员"));
            return;
          }
          const management = Array.isArray(roster.data) ? undefined : roster.data;
          const people = Array.isArray(roster.data) ? roster.data : roster.data.members;
          if (!management || management.collaborative) {
            const eligible = people.filter((person) => person.id !== task.assignee.id);
            setCandidates(eligible);
            if (!eligible.length) setLoadError("暂无可接手的课题成员");
            return;
          }
        }
        const result = await listStudentCandidates(signal);
        if (signal.aborted) return;
        if (result.data) setCandidates(result.data.filter((person) => person.id !== task.assignee.id));
        else setLoadError(errorMessage(result.error, "无法读取执行人候选"));
      } catch {
        if (!signal.aborted) setLoadError("无法读取执行人候选");
      }
    }
    void loadCandidates();
    return () => controller.abort();
  }, [action, advisor, task.assignee.id, task.topicId]);

  async function save() {
    const params = { path: { taskId: task.id }, header: originHeader() };
    const version = task.version;
    let result;
    if (action === "reassign") {
      if (!candidate) throw new Error("请选择新执行人");
      result = await api.POST("/api/tasks/{taskId}/reassign", { params, body: { version, assigneeId: candidate } });
    } else if (action === "submit") {
      if (!date || date === task.dueDate) throw new Error("请选择不同于当前截止日的日期");
      result = await api.POST("/api/tasks/{taskId}/deadline-requests", {
        params, body: { version, requestedDueDate: date, note },
      });
    } else {
      if (!pending) throw new Error("改期申请已结束");
      result = await api.POST("/api/tasks/{taskId}/deadline-requests/{requestId}/decision", {
        params: { ...params, path: { taskId: task.id, requestId: pending.id } }, body: { version, outcome: action, note },
      });
    }
    if (result.data) onSave(result.data, { submit: "已提交改期申请", approved: "已批准改期", rejected: "已驳回改期", reassign: "任务已转派" }[action]);
    else {
      const message = errorMessage(result.error, "无法保存任务");
      if ([403, 404, 409].includes(result.response.status)) onConflict(message);
      else throw new Error(message);
    }
  }

  return <TaskDialog title={labels[action]} submitLabel={labels[action]} close={close} save={save}>
    {action === "reassign" ? <>
      {loadError && <Alert tone="error" title={loadError} />}
      <Form.Item label="新执行人" required><Select searchable placeholder="选择新执行人" value={candidate}
        onValueChange={setCandidate} options={candidates.map((person) => ({
          value: person.id, label: candidates.some((other) => other.id !== person.id && other.name === person.name)
            ? `${person.name}（${person.id.slice(0, 6)}）` : person.name,
        }))} /></Form.Item>
      {pending && <Alert tone="warning" title="转派后，当前改期申请将结束" />}
    </> : <>
      <PropertyList><PropertyItem label="当前截止日期">{task.dueDate ?? "未设置"}</PropertyItem>
        {pending && <PropertyItem label="申请截止日期">{pending.requestedDueDate}</PropertyItem>}
      </PropertyList>
      {action === "submit" && <Form.Item label="申请截止日期" required>
        <DatePicker label="申请截止日期" value={date} onValueChange={(value) => setDate(value ?? "")} />
      </Form.Item>}
      <Form.Item label="意见"><Input.TextArea aria-label="意见" value={note} onChange={(event) => setNote(event.target.value)} /></Form.Item>
    </>}
  </TaskDialog>;
}
