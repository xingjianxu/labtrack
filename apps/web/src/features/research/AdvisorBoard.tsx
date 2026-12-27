import { beijingTime } from "../../lib/business-time";
import { useEffect, useRef, useState, type MouseEvent } from "react";
import {
  Alert, Button, Checkbox, DataTable, DatePicker, Dialog, Empty, Form, Icon, Input, PageLayout,
  Select, Spinner, Tag, Text, type DataTableColumn,
} from "@bixlab/mtone";
import { ChevronDown, ChevronRight, SlidersHorizontal } from "lucide-react";
import "./research.css";
import { PageLink as Link } from "../../lib/page-link";
import { errorMessage } from "../../lib/api";
import { history, navigate } from "../../lib/navigation";
import { journalHref } from "../journals/queries";
import { researchAgendaHref } from "../people/queries";
import { StudentProfileCard, useStudentDirectory } from "../people/StudentDirectory";
import { reportHref } from "../reports/queries";
import { CreateTaskDialog } from "../tasks/CreateTaskDialog";
import { TaskDialog } from "../tasks/TaskDialog";
import { statusLabels } from "../tasks/TaskFields";
import { AlertEvidence } from "./AlertEvidence";
import { alertLabel, BoardFilters, todoLabel } from "./BoardFilters";
import {
  followUpAlert, markAlertRead, useAlertFollowUp, useResearchBoard, useResearchBoardStudent,
  type BoardQuery, type BoardTask, type BoardTodo, type FollowUpInput, type InboxAlert, type StudentRow,
} from "./queries";

export type BoardSearch = BoardQuery & {
  studentId?: string;
  position?: string;
  positionIndex?: number;
  alertId?: string;
};

const pageSizes = [10, 20, 50, 100];
const wide: DataTableColumn<StudentRow>["responsive"] = ["lg", "xl", "xxl"];
const rowId = (studentId: string) => `research-student-${studentId}`;
const taskHref = (task: BoardTask) => `/tasks/${task.taskId}`;

function isPlainClick(event: MouseEvent) {
  return event.button === 0 && !event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey;
}

const noFact = <Text muted>—</Text>;

function RowFlags({ row, owner }: { row: StudentRow; owner: "advisor" | "student" }) {
  const counts = new Map<string, { amount: number; tone: "info" | "warning" | "error" }>();
  function add(label: string, tone: "info" | "warning" | "error") {
    counts.set(label, { amount: (counts.get(label)?.amount ?? 0) + 1, tone });
  }
  for (const todo of row.todos) {
    if (todo.owner !== owner) continue;
    if (todo.kind === "overdue") add("已超期", "error");
    else add(todoLabel(todo.kind), todo.kind === "deadline_change" || owner === "student" ? "warning" : "info");
  }
  if (owner === "student") {
    for (const alert of row.alerts) {
      if (alert.state === "active") add(alertLabel(alert.reason), "warning");
    }
  }
  if (!counts.size) return null;
  return <>{[...counts.entries()].map(([label, { amount, tone }]) => (
    <Tag key={label} tone={tone} size="sm">{label}{amount > 1 ? ` ${amount} 项` : ""}</Tag>
  ))}</>;
}

const columns: DataTableColumn<StudentRow>[] = [
  {
    key: "name",
    title: "学生 / 学位论文题目",
    render: (_, row) => (
      <div className="lt-research-board-name">
        <div className="lt-row">
          <StudentProfileCard personId={row.studentId} name={row.name}
            fallback={<Link href={`/people/${row.studentId}`}>{row.name}</Link>} />
          {row.enrollmentYear !== null && <Text muted>{row.enrollmentYear} 级</Text>}
        </div>
        <Text className="lt-research-board-thesis" muted>{row.thesisTitle ?? "未设题目"}</Text>
      </div>
    ),
  },
  {
    key: "nextTask",
    title: "最近到期任务",
    responsive: wide,
    render: (_, { nextTask }) => nextTask ? (
      <div>
        <Link href={taskHref(nextTask)}>{nextTask.title}</Link>
        <div className="lt-row lt-research-board-task-meta">
          <Text muted={!nextTask.overdue} type={nextTask.overdue ? "danger" : undefined}>
            {nextTask.dueDate ?? "未设截止日"}
          </Text>
          <Text muted>{statusLabels[nextTask.status]}</Text>
        </div>
      </div>
    ) : noFact,
  },
  {
    key: "progress",
    title: "最近有效结论",
    responsive: wide,
    render: (_, { progress }) => progress?.conclusion ?? noFact,
  },
  {
    key: "advisor",
    title: "导师待办",
    responsive: wide,
    render: (_, row) => row.todos.some(({ owner }) => owner === "advisor")
      ? <div className="lt-research-board-flags"><RowFlags row={row} owner="advisor" /></div>
      : noFact,
  },
  {
    key: "student",
    title: "学生提醒",
    render: (_, row) => {
      const advice = row.todos.some(({ owner }) => owner === "advisor");
      const attention = row.todos.some(({ owner }) => owner === "student") || row.alerts.some(({ state }) => state === "active");
      return <div className="lt-research-board-flags">
        <span className="lt-research-board-phone-flags">
          <RowFlags row={row} owner="advisor" />
          {!advice && !attention && <Text muted>暂无待处理事项</Text>}
        </span>
        <RowFlags row={row} owner="student" />
        {!attention && <span className="lt-research-board-desktop">{noFact}</span>}
      </div>;
    },
  },
];

function TaskItems({ tasks, todos, showStatus = true }: { tasks: BoardTask[]; todos: BoardTodo[]; showStatus?: boolean }) {
  return (
    <ul className="lt-stack lt-stack--sm">
      {tasks.map((task) => {
        const taskTodos = todos.filter((item) => item.taskId === task.taskId);
        return <li key={task.taskId} className="lt-row">
          <Link href={taskHref(task)}>{task.title}</Link>
          <Text muted>{task.dueDate ? `截止 ${task.dueDate}` : "未设截止日"}</Text>
          {showStatus && <Tag>{statusLabels[task.status]}</Tag>}
          {taskTodos.some((item) => item.kind === "task_confirmation") && <Tag>待确认任务</Tag>}
          {task.deadlineChangePending && <Tag tone="warning">改期待审</Tag>}
          {taskTodos.some((item) => item.owner === "advisor") && <Text muted>待导师处理</Text>}
          {task.overdue && <Tag tone="error">学生超期</Tag>}
        </li>;
      })}
    </ul>
  );
}

function todoHref(item: BoardTodo, studentId: string) {
  switch (item.kind) {
    case "topic_confirmation": return `/topics/${item.id}`;
    case "task_topic_request": return `/tasks?transferRequestId=${item.id}`;
    case "thesis_request": return `/people/${studentId}`;
    case "journal_edit": return item.date && journalHref(studentId, item.date);
    case "report_review":
    case "missing_report": return item.date && reportHref(studentId, item.date);
    default: return undefined;
  }
}

type AlertAction = FollowUpInput["action"];
type OnFollowUpResult = (id: string, result: "saved" | "conflict") => void;

const actionLabels: Record<AlertAction, string> = {
  snooze: "暂缓",
  review: "复查",
  resolve: "解决",
};

function FollowUpDialog({ value, action, close, saved, conflict }: {
  value: InboxAlert; action: AlertAction; close: () => void; saved: () => void;
  conflict: (version: number) => void;
}) {
  const [version] = useState(value.version);
  const [reviewOn, setReviewOn] = useState("");
  const [note, setNote] = useState("");

  async function save() {
    const response = await followUpAlert(value.id, {
      version, action, ...(reviewOn && { reviewOn }), ...(note.trim() && { note }),
    });
    if (response.response.status === 409) {
      conflict(version);
      return;
    }
    if (!response.data) throw new Error(errorMessage(response.error, "无法保存提醒跟进"));
    saved();
  }

  return <TaskDialog title={`${actionLabels[action]}提醒`} submitLabel="保存" close={close} save={save}
    submitDisabled={action === "snooze" && !reviewOn}>
    {(saving) => <>
      {action !== "resolve" && <DatePicker label="复查日期" value={reviewOn} disabled={saving}
        onValueChange={(value) => setReviewOn(value ?? "")} />}
      <Form.Item label="跟进备注">
        <Input.TextArea aria-label="跟进备注" maxLength={1000} value={note} disabled={saving}
          onChange={(event) => setNote(event.target.value)} />
      </Form.Item>
    </>}
  </TaskDialog>;
}

function AlertItem({ value, changed, onResult }: {
  value: InboxAlert; changed: () => void; onResult: OnFollowUpResult;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [action, setAction] = useState<AlertAction>();
  const [historyOpen, setHistoryOpen] = useState(false);
  const [conflictedVersion, setConflictedVersion] = useState<number>();

  function handleConflict(version: number) {
    setAction(undefined);
    setConflictedVersion(version);
    setHistoryOpen(true);
    onResult(value.id, "conflict");
  }

  async function markRead() {
    setBusy(true);
    setError("");
    try {
      const response = await markAlertRead(value.id);
      if (!response.data) throw new Error(errorMessage(response.error, "无法更新提醒"));
      changed();
    } catch (failure) {
      setError(errorMessage(failure, "无法更新提醒"));
    } finally {
      setBusy(false);
    }
  }

  return <article className="lt-stack lt-stack--sm">
    <div className="lt-row">
      <Text strong>{alertLabel(value.reason)}</Text>
      {value.topicId ? <Link href={`/topics/${value.topicId}`}>主课题</Link> : <Tag>个人</Tag>}
      {value.state !== "active" && <Tag>{value.state === "snoozed" ? "已暂缓" : "已解决"}</Tag>}
      {value.reviewOn && <Text>复查日期 {value.reviewOn}</Text>}
      {value.readAt && <Text muted>已读</Text>}
    </div>
    {error && <Alert tone="error" title={error} />}
    {value.state !== "resolved" && <div className="lt-row">
      {!value.readAt && <Button size="sm" variant="outline" loading={busy} disabled={busy}
        onClick={() => void markRead()}>标为已读</Button>}
      {(["snooze", "review", "resolve"] as const).map((choice) => <Button key={choice}
        size="sm" variant="ghost" disabled={conflictedVersion === value.version}
        onClick={() => { setError(""); setAction(choice); }}>{actionLabels[choice]}</Button>)}
    </div>}
    {value.history.length > 0 && <details open={historyOpen}
      onToggle={(event) => setHistoryOpen(event.currentTarget.open)}>
      <summary>跟进记录</summary>
      <ul className="lt-stack lt-stack--sm">
        {value.history.map((entry) => <li key={entry.version} className="lt-stack lt-stack--sm">
          <div className="lt-row">
            <Tag>{actionLabels[entry.action]}</Tag>
            <Text muted>{beijingTime(entry.occurredAt, true)}</Text>
            {entry.reviewOn && <Text>复查日期 {entry.reviewOn}</Text>}
          </div>
          {entry.note && <Text>{entry.note}</Text>}
        </li>)}
      </ul>
    </details>}
    {action && <FollowUpDialog value={value} action={action} close={() => setAction(undefined)}
      saved={() => onResult(value.id, "saved")} conflict={handleConflict} />}
  </article>;
}

function ExpandedAlert({ id, revision, changed, onResult }: {
  id: string; revision: number; changed: () => void; onResult: OnFollowUpResult;
}) {
  const { data, error } = useAlertFollowUp(id, revision);
  if (error) return <Alert tone="error" title={error} />;
  if (!data) return <Spinner label="加载提醒" />;
  return <AlertItem value={data} changed={changed} onResult={onResult} />;
}

function FollowUpLink({ id, revision, changed, onResult, close, evidence = true }: {
  id: string; revision: number; changed: () => void; onResult: OnFollowUpResult;
  close: () => void; evidence?: boolean;
}) {
  const { data, error } = useAlertFollowUp(id, revision);
  const { snapshot } = useStudentDirectory();
  const person = data && snapshot.students.get(data.studentId);
  return <section className="lt-stack" aria-label="提醒跟进">
    <div className="lt-row">
      {evidence && person && <StudentProfileCard personId={person.id} name={person.name} />}
      <Button size="sm" variant="ghost" onClick={close}>收起提醒</Button>
    </div>
    {error && <Alert tone="error" title={error} />}
    {!data && !error && <Spinner label="加载提醒" />}
    {data && <>
      <AlertItem value={data} changed={changed} onResult={onResult} />
      {evidence && <AlertEvidence studentId={data.studentId} onChange={changed} />}
    </>}
  </section>;
}

function ProgressFact({ value, studentId }: { value: StudentRow["progress"]; studentId: string }) {
  if (!value) return "暂无有效结论";
  return <div className="lt-stack lt-stack--sm">
    <Text>{value.conclusion}</Text>
    <div className="lt-row">
      {value.topicId && value.title && <Link href={`/topics/${value.topicId}`}>{value.title}</Link>}
      <Link href={reportHref(studentId, value.reportWeekStart)}>{value.weekStart}</Link>
    </div>
  </div>;
}

function StudentDetails({ row, revision, changed, onResult, next }: {
  row: StudentRow; revision: number; changed: () => void; onResult: OnFollowUpResult;
  next?: () => void;
}) {
  const { studentId, report, weekPlan } = row;
  const { data, error } = useResearchBoardStudent(studentId, revision);
  const [creating, setCreating] = useState(false);
  const [followUpId, setFollowUpId] = useState<string>();
  const sourceTodos = row.todos.filter((item) => !item.taskId);
  return (
    <div className="lt-stack lt-stack--sm" data-board-student={studentId} id={`${rowId(studentId)}-details`}>
      {error && <Alert tone="error" title={error} />}
      {!error && !data && <Spinner label="加载学生科研记录" />}
      {data && (
        <>
          <div className="lt-row">
            <Button size="sm" variant="outline" onClick={() => setCreating(true)}>交办任务</Button>
            <Link href={researchAgendaHref(studentId)}>加入组会议程</Link>
            {next && <Button size="sm" variant="ghost" onClick={next}>下一位</Button>}
          </div>
          <dl className="lt-person-profile-fields">
            <dt><Text muted>最近有效结论</Text></dt>
            <dd><ProgressFact value={row.progress} studentId={studentId} /></dd>
            {row.mainProgress && row.mainProgress.id !== row.progress?.id && <>
              <dt><Text muted>主课题最近结论</Text></dt>
              <dd><ProgressFact value={row.mainProgress} studentId={studentId} /></dd>
            </>}
            <dt><Text muted>最近应报周</Text></dt>
            <dd>{report ? <div className="lt-row">
              <Link href={reportHref(studentId, report.weekStart)}>{report.weekStart}</Link>
              <Tag>{report.state === "missing" ? "缺周报" : report.readAt ? "已阅" : "已提交"}</Tag>
            </div> : "尚无应报周"}</dd>
            <dt><Text muted>本周计划</Text></dt>
            <dd className="lt-row">
              <Link href={`/planning?studentId=${studentId}&weekStart=${weekPlan.weekStart}`}>
                {weekPlan.plannedCount ? `${weekPlan.plannedCount} 项` : "暂无安排"}
              </Link>
              {weekPlan.repeatedCount > 0 && <Text muted>其中 {weekPlan.repeatedCount} 项延续自前周</Text>}
            </dd>
            <dt><Text muted>学位论文题目</Text></dt>
            <dd>{row.thesisTitle ?? "尚未设置"}</dd>
            <dt><Text muted>最近有效日志</Text></dt>
            <dd>{data.sources.journal ? (
              <Link href={journalHref(studentId, data.sources.journal.date)}>{data.sources.journal.date}</Link>
            ) : "尚无有效日志"}</dd>
            <dt><Text muted>上次工作汇报</Text></dt>
            <dd>{data.sources.workPresentation ? (
              <Link href={`/presentations/${data.sources.workPresentation.presentationId}`}>{data.sources.workPresentation.date}</Link>
            ) : "尚无工作汇报"}</dd>
          </dl>
          {sourceTodos.length > 0 && <section aria-label="待办事项" className="lt-stack lt-stack--sm">
            <ul className="lt-stack lt-stack--sm">
              {sourceTodos.map((item) => {
                const href = todoHref(item, studentId);
                return <li className="lt-row" key={`${item.kind}:${item.id}`}>
                  {href ? <Link href={href} onClick={item.kind === "task_topic_request" ? (event) => {
                    if (!isPlainClick(event) || event.defaultPrevented) return;
                    event.preventDefault();
                    history.push(href, { taskTransferFromBoard: item.id });
                  } : undefined}>{item.title}</Link> : <Text>{item.title}</Text>}
                  {item.title !== todoLabel(item.kind) && <Tag>{todoLabel(item.kind)}</Tag>}
                  {item.date && <Text muted>{item.date}</Text>}
                </li>;
              })}
            </ul>
          </section>}
          {row.alerts.map((value) => <ExpandedAlert key={value.id} id={value.id} revision={revision} changed={changed}
            onResult={onResult} />)}
          <AlertEvidence studentId={studentId} onChange={changed} onFollowUp={setFollowUpId} />
          {followUpId && <FollowUpLink id={followUpId} revision={revision} changed={changed}
            onResult={onResult} evidence={false} close={() => setFollowUpId(undefined)} />}
          {data.otherTopicProgress.length > 0 && (
            <section className="lt-stack lt-stack--sm" aria-label="其他课题最近结论">
              <Text strong>其他课题最近结论</Text>
              <ul className="lt-stack lt-stack--sm">
                {data.otherTopicProgress.map((item) => (
                  <li key={item.topicId} className="lt-row">
                    <Link href={`/topics/${item.topicId}`}>{item.title}</Link>
                    <Link href={reportHref(studentId, item.reportWeekStart)}>{item.weekStart}</Link>
                    <Text>{item.conclusion}</Text>
                  </li>
                ))}
              </ul>
            </section>
          )}
          {data.tasks.length > 0 ? (
            <section className="lt-stack lt-stack--sm" aria-label="未结任务">
              <Text strong>未结任务</Text>
              <TaskItems tasks={data.tasks} todos={row.todos} />
            </section>
          ) : <Text muted>暂无需推进的任务</Text>}
          {data.pausedDeadlineChanges && (
            <section className="lt-stack lt-stack--sm" aria-label="暂缓任务的待审改期">
              <Text strong>暂缓任务的待审改期</Text>
              <TaskItems tasks={data.pausedDeadlineChanges} todos={row.todos} showStatus={false} />
            </section>
          )}
          {data.completedDeadlineChanges.length > 0 && (
            <section className="lt-stack lt-stack--sm" aria-label="已结任务的待审改期">
              <Text strong>已结任务的待审改期</Text>
              <TaskItems tasks={data.completedDeadlineChanges} todos={row.todos} showStatus={false} />
            </section>
          )}
        </>
      )}
      {creating && <CreateTaskDialog assigneeId={studentId} preferMainTopic
        onSaved={() => { setCreating(false); changed(); }} onClose={() => setCreating(false)} />}
    </div>
  );
}

export function AdvisorBoard({ search, changeSearch }: {
  search: BoardSearch;
  changeSearch: (search: BoardSearch, replace?: boolean) => void;
}) {
  const [searchText, setSearchText] = useState(search.name ?? "");
  const { snapshot, ensureLoaded, studentError, labelsFailed, invalidate } = useStudentDirectory();
  const [revision, setRevision] = useState(0);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [conflictAlertId, setConflictAlertId] = useState<string>();
  const moveFocus = useRef(false);
  const changed = () => setRevision((value) => value + 1);
  const { data, error } = useResearchBoard(search, revision);
  const { advisorId, directionId, year, mine, studentId, position, positionIndex, todo, attention, alertId } = search;
  const offset = search.offset ?? 0;
  const limit = search.limit ?? 20;
  const page = Math.floor(offset / limit) + 1;
  const name = searchText.trim() || undefined;

  const years = new Set<number>();
  for (const person of snapshot.students.values()) {
    if (person.inGroup && person.enrollmentMonth) years.add(Number(person.enrollmentMonth.slice(0, 4)));
  }
  if (year !== undefined) years.add(year);

  useEffect(ensureLoaded, [ensureLoaded]);
  useEffect(() => setSearchText(search.name ?? ""), [search.name]);
  useEffect(() => {
    if (name === search.name) return;
    const timer = window.setTimeout(() => {
      changeSearch({
        ...search, name, offset: undefined, studentId: undefined, position: undefined, positionIndex: undefined,
      }, true);
    }, 150);
    return () => window.clearTimeout(timer);
  }, [name, search, changeSearch]);

  useEffect(() => {
    if (!data) return;
    const expandedIndex = data.rows.findIndex((row) => row.studentId === studentId);
    const positionOnPage = data.rows.findIndex((row) => row.studentId === position);
    const currentIndex = expandedIndex < 0 ? positionOnPage : expandedIndex;
    const targetIndex = positionOnPage < 0 ? expandedIndex : positionOnPage;

    if (targetIndex >= 0 && (!studentId || expandedIndex >= 0)) {
      const target = document.getElementById(rowId(data.rows[targetIndex].studentId));
      target?.scrollIntoView({ block: "nearest" });
      if (moveFocus.current && target) {
        target.focus({ preventScroll: true });
        moveFocus.current = false;
      }
      if (positionIndex !== offset + currentIndex || (position && positionOnPage < 0)) {
        changeSearch({
          ...search, position: positionOnPage >= 0 ? position : undefined, positionIndex: offset + currentIndex,
        }, true);
      }
      return;
    }

    if (!studentId && !position && positionIndex === undefined) {
      if (offset > 0 && offset >= data.total) {
        const lastOffset = Math.max(0, Math.ceil(data.total / limit) - 1) * limit;
        changeSearch({ ...search, offset: lastOffset || undefined }, true);
      }
      return;
    }

    if (data.total === 0) {
      moveFocus.current = false;
      changeSearch({
        ...search, offset: undefined, studentId: undefined, position: undefined, positionIndex: undefined,
      }, true);
      return;
    }

    const nextIndex = Math.min(positionIndex ?? offset, data.total - 1);
    const next = data.rows[nextIndex - offset]?.studentId;
    const nextOffset = next ? offset : Math.floor(nextIndex / limit) * limit;
    moveFocus.current = true;
    changeSearch({
      ...search, offset: nextOffset || undefined, studentId: next, position: next, positionIndex: nextIndex,
    }, true);
  }, [data, studentId, position, positionIndex, offset, limit, search, changeSearch]);

  const handleFollowUpResult: OnFollowUpResult = (id, result) => {
    if (result === "conflict") setConflictAlertId(id);
    else setConflictAlertId((pending) => pending === id ? undefined : pending);
    changed();
  };

  function filter(patch: BoardQuery) {
    moveFocus.current = false;
    changeSearch({
      ...search, name, ...patch, offset: undefined, studentId: undefined, position: undefined,
      positionIndex: undefined, alertId: undefined,
    });
  }

  function nextStudent(index: number) {
    if (!data || offset + index + 1 >= data.total) return;
    const next = data.rows[index + 1]?.studentId;
    moveFocus.current = true;
    changeSearch({
      ...search, offset: next ? search.offset : offset + limit, studentId: next, position: next,
      positionIndex: offset + index + 1,
    });
  }

  function saveReturnPosition(event: MouseEvent<HTMLDivElement>) {
    if (!isPlainClick(event)) return;
    if (!(event.target instanceof Element) || !event.target.closest("a[href]")) return;
    const student = event.target.closest<HTMLElement>("[data-board-student]")?.dataset.boardStudent;
    if (student && position !== student) {
      const url = new URL(window.location.href);
      const index = data?.rows.findIndex((row) => row.studentId === (studentId ?? student)) ?? -1;
      url.searchParams.set("position", student);
      if (index >= 0) url.searchParams.set("positionIndex", String(offset + index));
      navigate(url.pathname + url.search + url.hash, { replace: true });
      // The following source link can push a new route in the same click.
      history.flush();
    }
  }

  const filtered = Boolean(name || advisorId || directionId || year || mine || todo || attention);
  const counts = data && <div className="lt-research-board-counts" aria-live="polite">
    <Text><strong>{data.total}</strong> 名在读学生</Text>
    <Text muted><span aria-hidden="true">· </span>{data.counts.people} 人有待办或提醒，共 {data.counts.items} 项</Text>
  </div>;
  const advancedFilters = <>
    <Select label="导师" placeholder="导师" clearable value={advisorId ?? null}
      options={[...snapshot.advisorNames].map(([value, label]) => ({ value, label }))}
      onValueChange={(value) => filter({ advisorId: value ?? undefined })} />
    <Select label="研究方向" placeholder="研究方向" clearable searchable value={directionId ?? null}
      options={[...snapshot.directionNames].map(([value, label]) => ({ value, label }))}
      onValueChange={(value) => filter({ directionId: value ?? undefined })} />
    <Select label="入学年份" placeholder="入学年份" clearable value={year?.toString() ?? null}
      options={[...years].sort((left, right) => right - left).map((value) => ({ value: String(value), label: String(value) }))}
      onValueChange={(value) => filter({ year: value ? Number(value) : undefined })} />
    <Checkbox label="我指导的学生" checked={mine === true}
      onCheckedChange={(checked) => filter({ mine: checked || undefined })} />
  </>;
  const reset = filtered && <Button type="button" variant="ghost" size="sm" onClick={() => {
    moveFocus.current = false;
    setSearchText("");
    changeSearch({ limit: search.limit });
  }}>重置</Button>;
  return (
    <PageLayout title="科研工作台" bordered={false} actions={<div className="lt-research-board-desktop">{counts}</div>}>
      <div className="lt-stack" onClickCapture={saveReturnPosition}>
        {error && <Alert tone="error" title={error} />}
        {(studentError || labelsFailed) && <Alert tone="error" title="部分学生筛选选项未能加载"
          action={<Button size="sm" onClick={invalidate}>重试加载筛选项</Button>} />}
        {conflictAlertId && <Alert tone="error" title="本次跟进未保存"
          description="提醒已更新，请核对最新跟进记录后重新操作。"
          closable onClose={() => setConflictAlertId(undefined)}
          action={<Button size="sm" onClick={() => {
            changeSearch({ ...search, alertId: conflictAlertId }, true);
            setConflictAlertId(undefined);
          }}>查看最新跟进</Button>} />}
        {alertId && <FollowUpLink id={alertId} revision={revision} changed={changed}
          onResult={handleFollowUpResult} close={() => changeSearch({ ...search, alertId: undefined }, true)} />}
        <div className="lt-research-board-toolbar">
          <BoardFilters todo={todo} attention={attention} change={filter} />
          <div className="lt-research-board-search">
            <Input.Search
              aria-label="按姓名筛选" placeholder="按姓名筛选" value={searchText} maxLength={200}
              onChange={(event) => setSearchText(event.target.value)}
              onSearch={() => { if (name !== search.name) filter({}); }}
              allowClear onClear={() => { setSearchText(""); filter({ name: undefined }); }}
            />
            <div className="lt-research-board-advanced">{advancedFilters}{reset}</div>
            <div className="lt-research-board-mobile">
              <Button type="button" variant="outline" icon={<Icon icon={SlidersHorizontal} />}
                aria-haspopup="dialog" onClick={() => setFiltersOpen(true)}>
                {advisorId || directionId || year || mine ? "筛选已启用" : "筛选"}
              </Button>
            </div>
          </div>
        </div>
        {filtersOpen && <Dialog open title="学生筛选" onOpenChange={setFiltersOpen}>
          <div className="lt-stack lt-research-board-dialog">
            {advancedFilters}
            <div className="lt-row">{reset}<Button onClick={() => setFiltersOpen(false)}>完成</Button></div>
          </div>
        </Dialog>}
        <div className="lt-research-board-mobile">{counts}</div>
        <DataTable className="lt-research-board-table"
          manual
          rowKey="studentId"
          dataSource={data?.rows ?? []}
          columns={columns}
          loading={{ spinning: !data && !error, tip: "加载科研工作台", delay: 150 }}
          empty={data ? <Empty title={filtered ? "没有符合筛选条件的学生" : "暂无在读学生"} /> : ""}
          onRow={(row) => ({ id: rowId(row.studentId), tabIndex: -1, "data-board-student": row.studentId })}
          pagination={data && data.total > 0 ? {
            total: data.total,
            current: page,
            pageSize: limit,
            size: "sm",
            showSizeChanger: true,
            pageSizeOptions: pageSizes,
            onChange: (nextPage, nextLimit) => {
              if (nextLimit !== limit) {
                filter({ limit: nextLimit });
                return;
              }
              moveFocus.current = false;
              changeSearch({
                ...search, offset: (nextPage - 1) * limit || undefined, studentId: undefined,
                position: undefined, positionIndex: undefined,
              });
            },
          } : false}
          expandable={{
            expandedRowKeys: studentId ? [studentId] : [],
            expandedRowRender: (row, index, _indent, expanded) => expanded ? (
              <StudentDetails row={row} revision={revision} changed={changed} onResult={handleFollowUpResult}
                next={data && offset + index + 1 < data.total ? () => nextStudent(index) : undefined} />
            ) : null,
            onExpand: (expanded, row) => {
              const index = data?.rows.findIndex((item) => item.studentId === row.studentId) ?? -1;
              changeSearch({
                ...search, studentId: expanded ? row.studentId : undefined, position: undefined,
                positionIndex: expanded && index >= 0 ? offset + index : undefined,
              });
            },
            expandIcon: ({ expanded, record, onExpand }) => (
              <Button
                type="button" variant="ghost" size="sm"
                icon={<Icon icon={expanded ? ChevronDown : ChevronRight} />}
                aria-label={`${expanded ? "收起" : "展开"} ${record.name}`}
                aria-expanded={expanded}
                aria-controls={expanded ? `${rowId(record.studentId)}-details` : undefined}
                onClick={(event) => onExpand(record, event)}
              />
            ),
          }}
        />
      </div>
    </PageLayout>
  );
}
