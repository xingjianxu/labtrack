import { useEffect, useMemo, useRef, useState, type MouseEvent } from "react";
import {
  Alert, Button, Checkbox, Empty, Input, Link, PageLayout, Pagination, Select, Spinner, Tag, Text, useToast,
} from "@bixlab/mtone";
import { createLink } from "@tanstack/react-router";
import type { operations } from "@labtrack/api-client";
import { Plus, SlidersHorizontal } from "lucide-react";
import { api, errorMessage } from "../../lib/api";
import { useSession } from "../auth/session";
import { history, navigate } from "../../lib/navigation";
import { StudentProfileCard, useStudentDirectory } from "../people/StudentDirectory";
import { CreateTaskDialog } from "./CreateTaskDialog";
import { TaskConfirmationDialog } from "./TaskConfirmation";
import { TaskDisposition } from "./TaskDisposition";
import { TopicTransfer, TopicTransferRequests } from "./TopicTransfer";
import {
  canManageTasks, canTransferTask, confirmationOptions, dispositionLabels, independentTopicOption,
  priorityLabels, priorityOptions, statusOptions, taskTopicOptions, TaskState, useTaskTopics,
  type TaskSummary,
} from "./TaskFields";
import "./tasks.css";

type Query = NonNullable<operations["listTaskSummaries"]["parameters"]["query"]>;
type TaskSearch = Omit<Query, "offset" | "limit" | "independent"> & { page?: number; transferRequestId?: string };
type TaskPage = operations["listTaskSummaries"]["responses"][200]["content"]["application/json"];
type Position = { taskPosition?: string; taskPositionIndex?: number };
const stateOptions = [...statusOptions, ...Object.entries(dispositionLabels).map(([value, label]) => ({ value, label }))];
const deadlineOptions = [{ value: "today", label: "今日到期" }, { value: "overdue", label: "已超期" }];
const TaskLink = createLink(Link);
const pageSize = 10;

function validId(value: unknown) {
  return typeof value === "string" && /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(value)
    ? value.toLowerCase()
    : undefined;
}

export function parseTaskSearch(search: Record<string, unknown>): TaskSearch {
  const page = typeof search.page === "number" && Number.isSafeInteger(search.page) && search.page > 1
    ? search.page
    : undefined;
  return {
    q: typeof search.q === "string" ? search.q.slice(0, 200) : undefined,
    state: stateOptions.find(({ value }) => value === search.state)?.value as Query["state"],
    confirmation: confirmationOptions.find(({ value }) => value === search.confirmation)?.value as Query["confirmation"],
    priority: priorityOptions.find(({ value }) => value === search.priority)?.value as Query["priority"],
    deadline: deadlineOptions.find(({ value }) => value === search.deadline)?.value as Query["deadline"],
    assigneeId: validId(search.assigneeId),
    topicId: search.topicId === independentTopicOption.value ? independentTopicOption.value : validId(search.topicId),
    page,
    transferRequestId: validId(search.transferRequestId),
  };
}

export function TasksPage({ search, updateSearch }: { search: TaskSearch; updateSearch: (next: TaskSearch) => void }) {
  const { session } = useSession();
  const toast = useToast();
  const manager = canManageTasks(session?.effective);
  const advisor = session?.effective.kind === "advisor";
  const student = session?.effective.kind === "student";
  const personId = session?.effective.personId;
  const canCreate = manager || student;
  const canFilterTopic = advisor || student;
  const topicResult = useTaskTopics(canFilterTopic);
  const { snapshot, ensureLoaded, studentError, studentsLoaded } = useStudentDirectory();
  const [result, setResult] = useState<TaskPage>();
  const [error, setError] = useState<string>();
  const [queryText, setQueryText] = useState(search.q ?? "");
  const [showFilters, setShowFilters] = useState(false);
  const [creating, setCreating] = useState(false);
  const [selection, setSelection] = useState<Map<string, TaskSummary>>(new Map());
  const [batch, setBatch] = useState<TaskSummary[]>();
  const [transfer, setTransfer] = useState<TaskSummary[]>();
  const [reload, setReload] = useState(0);
  const returnPosition = useRef(history.location.state as Position);
  const list = useRef<HTMLElement>(null);
  const page = search.page ?? 1;
  const independent = search.topicId === independentTopicOption.value;
  const assigneeId = manager ? search.assigneeId : undefined;
  const topicId = canFilterTopic && !independent ? search.topicId : undefined;
  const { q, state, priority, confirmation, deadline, transferRequestId } = search;
  const filtered = Boolean(q || state || priority || confirmation || deadline || assigneeId || search.topicId);
  const queryPending = queryText.trim() !== (q ?? "");
  const selectedTasks = [...selection.values()];

  function refresh() {
    setSelection(new Map());
    setReload((value) => value + 1);
  }

  function filter(value: Partial<TaskSearch>) {
    returnPosition.current = {};
    setSelection(new Map());
    updateSearch({ ...search, ...value, page: undefined });
  }

  useEffect(() => {
    const value = queryText.trim();
    if (value === (q ?? "")) return;
    const timer = window.setTimeout(() => filter({ q: value || undefined }), 200);
    return () => window.clearTimeout(timer);
  }, [queryText, search, updateSearch]);

  useEffect(() => { if (manager) ensureLoaded(); }, [manager, ensureLoaded]);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    setResult(undefined);
    setError(undefined);
    void api.GET("/api/tasks/summaries", {
      params: { query: {
        q, state, priority, confirmation, deadline, assigneeId, topicId,
        independent: canFilterTopic && independent, offset: (page - 1) * pageSize, limit: pageSize,
      } }, signal,
    }).then(({ data, error }) => {
      if (signal.aborted) return;
      if (data) setResult(data);
      else setError(errorMessage(error, "无法读取任务"));
    }).catch(() => { if (!signal.aborted) setError("无法读取任务"); });
    return () => controller.abort();
  }, [q, state, priority, confirmation, deadline, assigneeId, topicId, independent, canFilterTopic, page, reload]);

  useEffect(() => {
    if (!result) return;
    const last = Math.max(1, Math.ceil(result.total / pageSize));
    if (page > last) {
      updateSearch({ ...search, page: last > 1 ? last : undefined });
      return;
    }
    const { taskPosition, taskPositionIndex } = returnPosition.current;
    if (!taskPosition) return;
    const row = result.items.find(({ id }) => id === taskPosition) ?? result.items[Math.min(taskPositionIndex ?? 0, result.items.length - 1)];
    const target = row ? document.getElementById("task-title-" + row.id) : list.current;
    target?.scrollIntoView({ block: "nearest" });
    target?.focus({ preventScroll: true });
    returnPosition.current = {};
  }, [page, result, search, updateSearch]);

  const studentOptions = useMemo(() => {
    const students = Array.from(snapshot.students.values());
    const nameCounts = new Map<string, number>();
    for (const { name } of students) nameCounts.set(name, (nameCounts.get(name) ?? 0) + 1);
    return students.map(({ id, name }) => ({
      value: id,
      label: nameCounts.get(name) === 1 ? name : `${name}（${id.slice(0, 6)}）`,
    }));
  }, [snapshot.students]);

  function rememberPosition(event: MouseEvent, taskPosition: string, taskPositionIndex: number) {
    if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    history.replace(history.location.href, { ...history.location.state, taskPosition, taskPositionIndex });
    // Save this entry before the link queues its destination in the same click.
    history.flush();
  }

  function select(task: TaskSummary, checked: boolean) {
    setSelection((previous) => {
      const next = new Map(previous);
      if (checked) next.set(task.id, task);
      else next.delete(task.id);
      return next;
    });
  }

  const transferRequests = canFilterTopic && personId && (
    <TopicTransferRequests key={personId} advisor={advisor} personId={personId} revision={reload}
      requestId={transferRequestId} onChanged={refresh} />
  );
  return (
    <PageLayout title="任务" bordered={false} className="lt-tasks-page" actions={canCreate && (
      <Button tone="accent" variant="solid" icon={<Plus size={16} />} onClick={() => setCreating(true)}>
        {manager ? "交办任务" : "新建任务"}
      </Button>
    )}>
      {transferRequestId && (transferRequests || <Alert tone="info" title="该申请已处理或当前无法查看" />)}
      <section aria-label="任务列表" className="lt-task-list" tabIndex={-1} ref={list}>
        <div role="group" aria-label="任务列表操作" className="lt-task-toolbar">
          <Input.Search aria-label="搜索任务标题" placeholder="搜索任务标题" value={queryText} maxLength={200}
            onChange={(event) => setQueryText(event.target.value)} />
          <Button className="lt-task-more" variant="outline" aria-expanded={showFilters} aria-controls="task-filters"
            icon={<SlidersHorizontal size={16} />} onClick={() => setShowFilters(!showFilters)}>
            <span className="lt-task-more-desktop">更多筛选</span><span className="lt-task-more-mobile">筛选</span>
          </Button>
          <div className="lt-task-filters" data-expanded={showFilters} id="task-filters">
            {manager && <Select className="lt-task-assignee-filter" label="执行人" placeholder="执行人"
              options={studentOptions} searchable clearable disabled={!studentsLoaded} value={assigneeId ?? null}
              onValueChange={(value) => filter({ assigneeId: value ?? undefined })} />}
            {canFilterTopic && <Select label="课题" placeholder="课题"
              options={[independentTopicOption, ...taskTopicOptions(topicResult?.topics ?? [])]} searchable clearable
              value={search.topicId ?? null} onValueChange={(value) => filter({ topicId: value ?? undefined })} />}
            <Select label="状态" placeholder="状态" options={stateOptions} clearable
              value={state ?? null} onValueChange={(value) => filter({ state: value as Query["state"] ?? undefined })} />
            <Select label="截止日期" placeholder="截止日期" options={deadlineOptions} clearable
              value={deadline ?? null} onValueChange={(value) => filter({ deadline: value as Query["deadline"] ?? undefined })} />
            {(showFilters || priority || confirmation) && <>
              <Select className="lt-task-priority-filter" label="优先级" placeholder="优先级" options={priorityOptions}
                clearable value={priority ?? null} onValueChange={(value) => filter({ priority: value as Query["priority"] ?? undefined })} />
              <Select label="确认状态" placeholder="确认状态" options={confirmationOptions} clearable
                value={confirmation ?? null} onValueChange={(value) => filter({ confirmation: value as Query["confirmation"] ?? undefined })} />
            </>}
          </div>
        </div>
        {manager && studentError && <Alert tone="error" title={studentError} />}
        {topicResult?.error && <Alert tone="error" title={topicResult.error} />}
        {selectedTasks.length > 0 && <div className="lt-row lt-task-selection">
          <Text aria-live="polite">已选 {selectedTasks.length} 项</Text>
          {selectedTasks.every((task) => task.permissions.confirm) &&
            <Button size="sm" variant="outline" onClick={() => setBatch(selectedTasks)}>批量确认</Button>}
          <Button size="sm" variant="outline" disabled={selectedTasks.length > 100}
            onClick={() => setTransfer(selectedTasks)}>转入协作课题</Button>
        </div>}
        {queryPending || !error && !result ? <Spinner label="加载任务列表" />
          : error ? <Alert tone="error" title={error} action={<Button size="sm" onClick={refresh}>重试</Button>} />
          : !result ? null
          : !result.total ? <Empty title={filtered ? "没有符合条件的任务" : "暂无任务"} />
          : <>
            <div className="lt-task-grid lt-task-heading" aria-hidden="true">
              <span /><span>任务标题</span><span>执行人</span><span>优先级</span><span>截止日期</span>
              <span>执行与确认</span><span>操作</span>
            </div>
            <ul className="lt-task-rows">
              {result.items.map((task, index) => (
                <li className="lt-task-grid lt-task-row" key={task.id}>
                  <span className="lt-task-check">
                    {canTransferTask(task) && (advisor || student && task.assignee.id === personId) &&
                      <Checkbox aria-label={`选择${task.title}`} checked={selection.has(task.id)}
                        onCheckedChange={(checked) => select(task, checked)} />}
                  </span>
                  <TaskLink className="lt-task-title" id={"task-title-" + task.id} to="/tasks/$taskId"
                    params={{ taskId: task.id }} onClick={(event) => rememberPosition(event, task.id, index)}>
                    <Text strong>{task.title}</Text>
                  </TaskLink>
                  <span className="lt-task-assignee">
                    {(manager || task.assignee.id !== personId) &&
                      <StudentProfileCard personId={task.assignee.id} name={task.assignee.name} />}
                  </span>
                  <span className="lt-task-priority" data-priority={task.priority}>{priorityLabels[task.priority]}
                    <span className="lt-task-priority-label">优先级</span>
                  </span>
                  <span className="lt-task-deadline" data-overdue={task.overdue} data-due-today={task.dueToday}>
                    {task.dueDate ? <time dateTime={task.dueDate}>{task.dueDate}</time> : <span className="lt-task-no-date">—</span>}
                  </span>
                  <span className="lt-task-state">
                    <TaskState task={task} showDeadline={false} />
                    {task.overdue && <Tag size="sm" className="lt-task-deadline-tag" tone="error">已超期</Tag>}
                    {task.dueToday && <Tag size="sm" className="lt-task-deadline-tag" tone="warning">今日到期</Tag>}
                  </span>
                  <div className="lt-task-operation"><TaskDisposition task={task} onChanged={refresh} compact /></div>
                </li>
              ))}
            </ul>
            <Pagination className="lt-task-footer" size="sm" page={page} pageSize={pageSize} total={result.total} onPageChange={(next) => {
              returnPosition.current = {};
              updateSearch({ ...search, page: next > 1 ? next : undefined });
            }} />
          </>}
      </section>
      {!transferRequestId && transferRequests}
      {transfer && <TopicTransfer key={personId} tasks={transfer} advisor={advisor}
        close={() => setTransfer(undefined)} onChanged={refresh} />}
      {creating && <CreateTaskDialog onClose={() => setCreating(false)}
        onSaved={({ task }) => navigate(`/tasks/${task.id}`)} />}
      {batch && <TaskConfirmationDialog tasks={batch} onClose={() => setBatch(undefined)}
        onSaved={() => { refresh(); toast.success({ title: "任务确认已处理" }); }}
        onConflict={(message) => { refresh(); toast.error({ title: message }); }} />}
    </PageLayout>
  );
}
