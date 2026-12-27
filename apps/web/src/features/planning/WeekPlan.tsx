import { useEffect, useState } from "react";
import {
  Alert, Button, ButtonGroup, Checkbox, DataList, DatePicker, Empty, Form, InlineList,
  Input, PageLayout, RadioGroup, Select, Tag, Text, Toolbar, useToast,
} from "@bixlab/mtone";
import { PageLink as Link } from "../../lib/page-link";
import { api, errorMessage, type PersonView } from "../../lib/api";
import { navigate } from "../../lib/navigation";
import { useSession } from "../auth/session";
import { listPeople } from "../people/queries";
import { StudentProfileCard } from "../people/StudentDirectory";
import { TaskDialog } from "../tasks/TaskDialog";
import { emptyTask, TaskFields, type Task } from "../tasks/TaskFields";
import {
  carryWeeklyItem, createWeeklyItem, listWeeklyItems, planWeek, shiftPlanDate, thisPlanWeek,
  updateWeeklyItem, type WeekItem, type WeekTarget,
} from "./queries";

export const resultLabels: Record<NonNullable<WeekItem["result"]>, string> = {
  completed: "完成", partial: "部分完成", incomplete: "未完成", cancelled: "取消",
};
const resultOptions = [
  { value: "unrecorded", label: "未记录" },
  ...Object.entries(resultLabels).map(([value, label]) => ({ value, label })),
];
const taskModes = [
  { value: "existing", label: "关联已有任务" },
  { value: "new", label: "新建任务" },
];
const createModes = [{ value: "independent", label: "独立事项" }, ...taskModes];

type Editor = { kind: "create" } | { kind: "edit" | "carry" | "link"; item: WeekItem };

export function WeekPlan({ studentId, weekStart, readOnly = false, focusItemId }: WeekTarget & {
  readOnly?: boolean;
  focusItemId?: string;
}) {
  const { session } = useSession();
  return <WeekPlanItems key={`${session?.effective.accountId}:${studentId}:${weekStart}`}
    studentId={studentId} weekStart={weekStart} readOnly={readOnly} focusItemId={focusItemId} />;
}

function WeekPlanItems({ studentId, weekStart, readOnly, focusItemId }: WeekTarget & {
  readOnly: boolean;
  focusItemId?: string;
}) {
  const toast = useToast();
  const [items, setItems] = useState<WeekItem[]>();
  const [error, setError] = useState("");
  const [revision, setRevision] = useState(0);
  const [editing, setEditing] = useState<Editor>();
  const refresh = () => {
    setItems(undefined);
    setRevision((value) => value + 1);
  };

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    const fail = (message: string) => {
      if (signal.aborted) return;
      setItems(undefined);
      setError(message);
    };
    setError("");
    void listWeeklyItems({ studentId, weekStart }, signal).then(({ data, error }) => {
      if (signal.aborted) return;
      if (data) setItems(data);
      else fail(errorMessage(error, "无法读取周计划"));
    }).catch(() => fail("无法读取周计划"));
    return () => controller.abort();
  }, [studentId, weekStart, revision]);

  useEffect(() => {
    if (items && focusItemId) document.getElementById(`weekly-item-${focusItemId}`)?.focus();
  }, [items, focusItemId]);

  const canEdit = !readOnly && !!items;
  return <>
    <DataList items={items ?? []} getKey={(item) => item.id} getLabel={(item) => item.goal}
      loading={!items && !error}
      toolbar={canEdit && <Toolbar aria-label="周计划操作" end={
        <Button tone="accent" variant="solid" onClick={() => setEditing({ kind: "create" })}>新增事项</Button>
      } />}
      empty={error ? <Alert tone="error" title={error} action={<Button size="sm" onClick={refresh}>重试</Button>} />
        : <Empty title="本周暂无计划" />}
      renderItem={(item) => <DataList.Item id={`weekly-item-${item.id}`} tabIndex={-1}
        title={<Text strong>{item.goal}</Text>}
        description={<InlineList>
          {item.dueDate && <time dateTime={item.dueDate}>{item.dueDate}</time>}
          {item.taskId && <Link href={`/tasks/${item.taskId}`}>打开任务</Link>}
          {item.taskLinked && !item.taskId && <span>关联任务已不可读</span>}
          {item.carryCount > 0 && <span>已延续 {item.carryCount} 次</span>}
          {item.previousId && item.previousWeekStart && <Link href={
            planningHref(item.previousWeekStart, studentId, item.previousId)
          }>前一项 · {item.previousWeekStart}</Link>}
          {item.nextId && item.nextWeekStart && <Link href={
            planningHref(item.nextWeekStart, studentId, item.nextId)
          }>后一项 · {item.nextWeekStart}</Link>}
          {item.reason && <span>{item.reason}</span>}
        </InlineList>}
        trailing={<InlineList>
          {item.result && <Tag tone={item.result === "completed" ? "success" : "neutral"}>{resultLabels[item.result]}</Tag>}
          {item.deferred && <Tag tone="warning">已暂缓</Tag>}
        </InlineList>}
      />}
      renderActions={canEdit ? (item) => {
        const active = item.result !== "completed" && item.result !== "cancelled" && !item.nextId;
        return <div className="lt-row">
          <Button size="sm" variant="ghost" onClick={() => setEditing({ kind: "edit", item })}>调整事项</Button>
          {active && !item.taskLinked && <Button size="sm" variant="ghost"
            onClick={() => setEditing({ kind: "link", item })}>关联或新建任务</Button>}
          {active && shiftPlanDate(item.weekStart, 7) && <Button size="sm" variant="ghost"
            onClick={() => setEditing({ kind: "carry", item })}>延续到下周</Button>}
        </div>;
      } : undefined}
      expansion={{
        isExpandable: (item) => item.adjustments.length > 0,
        renderDetail: (item) => <div className="lt-stack">
          <Text strong>原计划</Text>
          <InlineList><span>{item.originalGoal}</span>
            {item.originalDueDate && <time dateTime={item.originalDueDate}>{item.originalDueDate}</time>}
          </InlineList>
          {item.adjustments.map(({ version, goal, dueDate, changedAt }) => <InlineList key={version}>
            <time dateTime={changedAt}>{adjustmentTime.format(new Date(changedAt))}</time>
            <span>{goal}</span>
            {dueDate && <time dateTime={dueDate}>{dueDate}</time>}
          </InlineList>)}
        </div>,
      }}
    />
    {editing && <WeekItemEditor editor={editing} target={{ studentId, weekStart }} close={() => setEditing(undefined)}
      saved={(message) => { refresh(); toast.success({ title: message }); }}
      conflicted={(message) => { refresh(); toast.error({ title: message }); }} />}
  </>;
}

const adjustmentTime = new Intl.DateTimeFormat("zh-CN", {
  timeZone: "Asia/Shanghai", dateStyle: "short", timeStyle: "short",
});

function WeekItemEditor({ editor, target, close, saved, conflicted }: {
  editor: Editor;
  target: WeekTarget;
  close: () => void;
  saved: (message: string) => void;
  conflicted: (message: string) => void;
}) {
  const item = "item" in editor ? editor.item : undefined;
  const [goal, setGoal] = useState(item?.goal ?? "");
  const [dueDate, setDueDate] = useState(editor.kind === "edit" ? editor.item.dueDate : null);
  const [result, setResult] = useState<WeekItem["result"]>(item?.result ?? null);
  const [reason, setReason] = useState(item?.reason ?? "");
  const [deferred, setDeferred] = useState(item?.deferred ?? false);
  const [mode, setMode] = useState(editor.kind === "link" ? "existing" : "independent");
  const [taskId, setTaskId] = useState<string | null>(null);
  const [newTask, setNewTask] = useState(() => ({ ...emptyTask, title: editor.kind === "link" ? editor.item.goal : "" }));
  const nextWeek = shiftPlanDate(target.weekStart, 7);
  const [carryWeek, setCarryWeek] = useState(nextWeek);
  const labels = {
    create: { title: "新增事项", submit: "保存事项", success: "事项已创建" },
    edit: { title: "调整事项", submit: "保存调整", success: "事项已调整" },
    carry: { title: "延续事项", submit: "保存延续", success: "事项已延续" },
    link: { title: "关联或新建任务", submit: "保存任务关联", success: "任务已关联" },
  }[editor.kind];

  async function save() {
    const link = mode === "existing" && taskId ? { taskId } : mode === "new" ? { newTask } : {};
    if (mode === "existing" && !taskId) throw new Error("请选择关联任务");
    if (mode === "new" && !newTask.title.trim()) throw new Error("请填写任务标题");
    if (editor.kind !== "link" && !goal.trim()) throw new Error("请填写本周目标");

    let response;
    switch (editor.kind) {
      case "create":
        response = await createWeeklyItem({ ...target, goal, dueDate, ...link });
        break;
      case "edit":
        response = await updateWeeklyItem(editor.item.id, {
          version: editor.item.version, goal, dueDate, result, reason: reason.trim() || null, deferred,
        });
        break;
      case "link":
        response = await updateWeeklyItem(editor.item.id, { version: editor.item.version, ...link });
        break;
      case "carry":
        if (!carryWeek) throw new Error("请选择延续周");
        response = await carryWeeklyItem(editor.item.id, {
          version: editor.item.version, weekStart: carryWeek, goal, dueDate,
          ...(!editor.item.reason && reason.trim() && { reason: reason.trim() }),
        });
        break;
    }
    if (!response.data) {
      const message = errorMessage(response.error);
      if (response.response.status === 409) {
        conflicted(message);
        return;
      }
      throw new Error(message);
    }
    saved(labels.success);
  }

  return <TaskDialog title={labels.title} submitLabel={labels.submit} close={close} save={save}>
    {(saving) => <>
      {editor.kind === "carry" && <Form.Item label="延续周" required>
        <DatePicker label="延续周" value={carryWeek ?? ""} min={nextWeek} disabled={saving}
          onValueChange={(date) => setCarryWeek(planWeek(date))} />
      </Form.Item>}
      {editor.kind !== "link" && <>
        <Form.Item label="本周目标" required>
          <Input.TextArea aria-label="本周目标" value={goal} required maxLength={4000} disabled={saving}
            onChange={(event) => setGoal(event.target.value)} />
        </Form.Item>
        <Form.Item label="计划日期">
          <DatePicker label="计划日期" value={dueDate ?? ""} clearable disabled={saving}
            onValueChange={(date) => setDueDate(date || null)} />
        </Form.Item>
      </>}
      {(editor.kind === "create" || editor.kind === "link") && <>
        <RadioGroup label="任务关联" value={mode} onValueChange={setMode} disabled={saving}
          options={editor.kind === "create" ? createModes : taskModes} />
        {mode === "existing" && <EligibleTaskSelect studentId={target.studentId} taskId={taskId}
          onChange={setTaskId} disabled={saving} />}
        {mode === "new" && <TaskFields value={newTask} onChange={setNewTask} showDueDate />}
      </>}
      {editor.kind === "edit" && <>
        <Form.Item label="执行结果">
          <Select label="执行结果" value={result ?? "unrecorded"} options={resultOptions} disabled={saving}
            onValueChange={(value) => setResult(value === "unrecorded" ? null : value as WeekItem["result"])} />
        </Form.Item>
        <Checkbox label="暂缓" checked={deferred} onCheckedChange={setDeferred} disabled={saving} />
      </>}
      {(editor.kind === "edit" || (editor.kind === "carry" && !editor.item.reason)) && <Form.Item label="原因">
        <Input.TextArea aria-label="原因" value={reason} maxLength={4000} disabled={saving}
          onChange={(event) => setReason(event.target.value)} />
      </Form.Item>}
    </>}
  </TaskDialog>;
}

function EligibleTaskSelect({ studentId, taskId, onChange, disabled }: {
  studentId: string;
  taskId: string | null;
  onChange: (id: string | null) => void;
  disabled: boolean;
}) {
  const [tasks, setTasks] = useState<Task[]>();
  const [error, setError] = useState("");
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    void api.GET("/api/tasks", { params: { query: { assigneeId: studentId, executableOnly: true } }, signal }).then(({ data, error }) => {
      if (signal.aborted) return;
      if (data) setTasks(data.filter((task) => task.assignee.id === studentId && task.disposition.state === "active"
        && task.status !== "completed" && task.confirmation !== "declined"));
      else setError(errorMessage(error, "无法读取关联任务"));
    }).catch(() => { if (!signal.aborted) setError("无法读取关联任务"); });
    return () => controller.abort();
  }, [studentId]);

  return <Form.Item label="关联任务" required>
    {error ? <Alert tone="error" title={error} /> : <Select label="关联任务" value={taskId}
      placeholder="选择关联任务" searchable disabled={disabled || !tasks} onValueChange={onChange}
      emptyContent="当前没有可关联的任务"
      options={tasks?.map((task) => ({ value: task.id, label: task.title })) ?? []} />}
  </Form.Item>;
}

function planningHref(weekStart: string, studentId?: string, itemId?: string) {
  const query = new URLSearchParams({ weekStart });
  if (studentId) query.set("studentId", studentId);
  if (itemId) query.set("itemId", itemId);
  return `/planning?${query}`;
}

export function PlanningPage({ studentId: requestedStudent, weekStart: requestedWeek, itemId }: {
  studentId?: string;
  weekStart?: string;
  itemId?: string;
}) {
  const { session } = useSession();
  const advisor = session?.effective.kind === "advisor";
  const [roster, setRoster] = useState<{ students?: PersonView[]; error?: string }>();
  useEffect(() => {
    if (!advisor) return;
    const controller = new AbortController();
    const { signal } = controller;
    void listPeople({ query: { kind: "student" }, signal }).then(({ data, error }) => {
      if (signal.aborted) return;
      setRoster(data ? { students: data } : { error: errorMessage(error, "无法读取学生名单") });
    }).catch(() => { if (!signal.aborted) setRoster({ error: "无法读取学生名单" }); });
    return () => controller.abort();
  }, [advisor, session?.effective.accountId]);

  const today = thisPlanWeek();
  const weekStart = requestedWeek ?? today;
  const students = advisor ? roster?.students : undefined;
  const studentId = requestedStudent ?? (advisor ? students?.find((student) => student.inGroup)?.id ?? students?.[0]?.id
    : session?.effective.personId);
  const student = students?.find((student) => student.id === studentId);
  const earlier = shiftPlanDate(weekStart, -7);
  const later = shiftPlanDate(weekStart, 7);
  function openWeek(week: string, id = requestedStudent) {
    navigate(planningHref(week, id));
  }

  return <PageLayout title="周计划" bordered={false}>
    <div className="lt-stack">
      <Toolbar aria-label="选择计划周" start={<>
        <ButtonGroup size="sm" connected aria-label="切换计划周">
          <Button variant="outline" disabled={!earlier} onClick={() => earlier && openWeek(earlier)}>上一周</Button>
          <Button variant="outline" onClick={() => openWeek(today)}>本周</Button>
          <Button variant="outline" disabled={!later} onClick={() => later && openWeek(later)}>下一周</Button>
        </ButtonGroup>
        <DatePicker label="计划周" size="sm" value={weekStart} onValueChange={(date) => {
          const week = planWeek(date);
          if (week) openWeek(week);
        }} />
        <Text muted>至 {shiftPlanDate(weekStart, 6) ?? weekStart}</Text>
      </>} end={advisor && <>
        <Select label="学生" placeholder="选择学生" size="sm" searchable value={studentId ?? null}
          onValueChange={(id) => { if (id) openWeek(weekStart, id); }} disabled={!students}
          options={students?.map((person) => ({ value: person.id, label: person.name })) ?? []} />
        {student && <StudentProfileCard personId={student.id} name={student.name} label="学生档案" showAvatar={false} />}
      </>} />
      {advisor && roster?.error && <Alert tone="error" title={roster.error} />}
      {students?.length === 0 && !studentId && <Empty title="暂无学生" />}
      {studentId && <WeekPlan studentId={studentId} weekStart={weekStart}
        readOnly={student?.inGroup === false} focusItemId={itemId} />}
    </div>
  </PageLayout>;
}
