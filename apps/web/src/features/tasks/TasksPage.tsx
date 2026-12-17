import { useEffect, useMemo, useState } from "react";
import {
  Alert,
  Button,
  Checkbox,
  DataList,
  Empty,
  InlineList,
  Link,
  PageLayout,
  Select,
  Text,
  Toolbar,
  useToast,
} from "@bixlab/mtone";
import { api, errorMessage, type PersonView } from "../../lib/api";
import { useSession } from "../auth/session";
import { navigate } from "../../lib/navigation";
import { StudentProfileCard } from "../people/StudentDirectory";
import { listPeople } from "../people/queries";
import { CreateTaskDialog } from "./CreateTaskDialog";
import { TaskConfirmationDialog } from "./TaskConfirmation";
import {
  canManageTasks,
  confirmationOptions,
  priorityLabels,
  priorityOptions,
  statusOptions,
  TaskState,
  type Task,
  type TaskConfirmationState,
  type TaskPriority,
  type TaskStatus,
} from "./TaskFields";

export function TasksPage() {
  const { session } = useSession();
  const toast = useToast();
  const manager = canManageTasks(session?.effective);
  const canCreate = manager || session?.effective.kind === "student";
  const [tasks, setTasks] = useState<Task[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [status, setStatus] = useState<TaskStatus | null>(null);
  const [priority, setPriority] = useState<TaskPriority | null>(null);
  const [confirmation, setConfirmation] = useState<TaskConfirmationState | null>(null);
  const [deadline, setDeadline] = useState<string | null>(null);
  const [assigneeId, setAssigneeId] = useState<string | null>(null);
  const [students, setStudents] = useState<PersonView[] | null>(null);
  const [studentError, setStudentError] = useState<string | null>(null);
  const [page, setPage] = useState(1);
  const [creating, setCreating] = useState(false);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [batch, setBatch] = useState<Task[]>();
  const [reload, setReload] = useState(0);
  const createLabel = manager ? "交办任务" : "新建任务";
  const selectedTasks = tasks?.filter((task) => task.permissions.confirm && selectedIds.includes(task.id)) ?? [];

  function refresh() {
    setSelectedIds([]);
    setReload((value) => value + 1);
  }

  function resetFilteredSelection() {
    setSelectedIds([]);
    setPage(1);
  }

  useEffect(() => {
    setSelectedIds([]);
    setBatch(undefined);
  }, [session?.effective.personId, manager]);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    setTasks(null);
    setError(null);
    setPage(1);
    async function load() {
      try {
        const result = await api.GET("/api/tasks", { signal });
        if (signal.aborted) return;
        if (result.data) setTasks(result.data);
        else setError(errorMessage(result.error, "无法读取任务"));
      } catch {
        if (!signal.aborted) setError("无法读取任务");
      }
    }
    void load();
    return () => controller.abort();
  }, [session?.effective.personId, manager, reload]);

  useEffect(() => {
    if (!manager) {
      setStudents(null);
      setStudentError(null);
      setAssigneeId(null);
      return;
    }
    const controller = new AbortController();
    const { signal } = controller;
    setStudentError(null);
    void listPeople({ query: { kind: "student" }, signal })
      .then((res) => {
        if (signal.aborted) return;
        if (res.data) setStudents(res.data);
        else setStudentError(errorMessage(res.error, "无法读取执行人"));
      })
      .catch(() => {
        if (!signal.aborted) setStudentError("无法读取执行人");
      });
    return () => controller.abort();
  }, [manager]);

  const studentOptions = useMemo(() => {
    const nameCounts = new Map<string, number>();
    for (const { name } of students ?? []) {
      nameCounts.set(name, (nameCounts.get(name) ?? 0) + 1);
    }
    return (students ?? []).map(({ id, name }) => ({
      value: id,
      label: nameCounts.get(name) === 1 ? name : `${name}（${id.slice(0, 6)}）`,
    }));
  }, [students]);

  return (
    <PageLayout title="任务" bordered={false}>
      <DataList
        aria-label="任务列表"
        items={tasks ?? []}
        getKey={(task) => task.id}
        getLabel={(task) => task.title}
        loading={tasks === null && !error}
        empty={
          error ? (
            <Alert tone="error" title={error} />
          ) : (
            <Empty title={tasks?.length ? "没有符合条件的任务" : "暂无任务"} />
          )
        }
        search={{
          value: search,
          onChange: (value) => {
            setSearch(value);
            resetFilteredSelection();
          },
          match: (task, query) => task.title.toLocaleLowerCase().includes(query.toLocaleLowerCase()),
        }}
        filter={(task) =>
          (!status || task.status === status) &&
          (!priority || task.priority === priority) &&
          (!confirmation || task.confirmation === confirmation) &&
          (!deadline || (deadline === "today" && task.dueToday) || (deadline === "overdue" && task.overdue)) &&
          (!manager || !assigneeId || task.assignee.id === assigneeId)
        }
        pagination={tasks ? { page, pageSize: 10, onPageChange: setPage } : undefined}
        toolbar={
          <>
            <Toolbar
              aria-label="任务列表操作"
              controlStyle="default"
              search={<DataList.Search label="搜索任务标题" placeholder="搜索任务标题" />}
              start={
                <>
                  {manager && (
                    <Select
                      className="lt-task-assignee-filter"
                      label="执行人"
                      placeholder="执行人"
                      options={studentOptions}
                      searchable
                      clearable
                      disabled={students === null}
                      aria-busy={students === null && !studentError}
                      value={assigneeId}
                      onValueChange={(value) => {
                        setAssigneeId(value);
                        resetFilteredSelection();
                      }}
                    />
                  )}
                  <Select
                    className="lt-task-status-filter"
                    label="状态"
                    placeholder="状态"
                    options={statusOptions}
                    clearable
                    value={status}
                    onValueChange={(value) => {
                      setStatus(value ? (value as TaskStatus) : null);
                      resetFilteredSelection();
                    }}
                  />
                  <Select
                    label="确认状态"
                    placeholder="确认状态"
                    options={confirmationOptions}
                    clearable
                    value={confirmation}
                    onValueChange={(value) => {
                      setConfirmation(value as TaskConfirmationState | null);
                      resetFilteredSelection();
                    }}
                  />
                  <Select
                    label="截止日期"
                    placeholder="截止日期"
                    options={[{ value: "today", label: "今日到期" }, { value: "overdue", label: "已超期" }]}
                    clearable
                    value={deadline}
                    onValueChange={(value) => {
                      setDeadline(value);
                      resetFilteredSelection();
                    }}
                  />
                  <Select
                    className="lt-task-priority-filter"
                    label="优先级"
                    placeholder="优先级"
                    options={priorityOptions}
                    clearable
                    value={priority}
                    onValueChange={(value) => {
                      setPriority(value ? (value as TaskPriority) : null);
                      resetFilteredSelection();
                    }}
                  />
                </>
              }
              end={
                <>
                  {selectedTasks.length > 0 && <>
                    <Text aria-live="polite">已选 {selectedTasks.length} 项</Text>
                    <Button variant="outline" onClick={() => setBatch(selectedTasks)}>批量确认</Button>
                  </>}
                  {canCreate && <Button tone="accent" variant="solid" onClick={() => setCreating(true)}>
                    {createLabel}
                  </Button>}
                </>
              }
            />
            {manager && studentError && <Alert tone="error" title={studentError} />}
          </>
        }
        renderItem={(task) => (
          <DataList.Item
            title={
              <Link href={`/tasks/${task.id}`}>
                <Text strong>{task.title}</Text>
              </Link>
            }
            meta={
              <InlineList>
                {manager && (
                  <span>
                    <StudentProfileCard personId={task.assignee.id} name={task.assignee.name} />
                  </span>
                )}
                <span>{priorityLabels[task.priority]}优先级</span>
                {task.dueDate && (
                  <span>
                    截止 <time dateTime={task.dueDate}>{task.dueDate}</time>
                  </span>
                )}
              </InlineList>
            }
            trailing={
              <div className="lt-row">
                <TaskState task={task} />
                {task.permissions.confirm && <Checkbox aria-label={`选择${task.title}`}
                  checked={selectedIds.includes(task.id)} onCheckedChange={(checked) => {
                    setSelectedIds((ids) => checked ? [...ids, task.id] : ids.filter((id) => id !== task.id));
                  }} />}
              </div>
            }
          />
        )}
      />
      {creating && <CreateTaskDialog onClose={() => setCreating(false)}
        onSaved={({ task }) => navigate(`/tasks/${task.id}`)} />}
      {batch && <TaskConfirmationDialog tasks={batch} onClose={() => setBatch(undefined)}
        onSaved={() => { refresh(); toast.success({ title: "任务确认已处理" }); }}
        onConflict={(message) => { refresh(); toast.error({ title: message }); }} />}
    </PageLayout>
  );
}
