import { useEffect, useId, useMemo, useState, type FormEvent } from "react";
import {
  Alert,
  Button,
  DataList,
  Dialog,
  Empty,
  Form,
  InlineList,
  Link,
  PageLayout,
  Select,
  Text,
  Toolbar,
} from "@bixlab/mtone";
import type { components } from "@labtrack/api-client";
import { api, errorMessage, originHeader, type PersonView } from "../../lib/api";
import { useSession } from "../auth/session";
import { navigate } from "../../lib/navigation";
import { StudentProfileCard } from "../people/StudentDirectory";
import { listPeople, listStudentCandidates } from "../people/queries";
import {
  canManageTasks,
  emptyTask,
  priorityLabels,
  priorityOptions,
  statusOptions,
  TaskFields,
  TaskState,
  type Task,
  type TaskPriority,
  type TaskStatus,
} from "./TaskFields";

type Candidate = components["schemas"]["PersonRef"];

export function TasksPage() {
  const { session } = useSession();
  const manager = canManageTasks(session?.effective);
  const canCreate = manager || session?.effective.kind === "student";
  const [tasks, setTasks] = useState<Task[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [status, setStatus] = useState<TaskStatus | null>(null);
  const [priority, setPriority] = useState<TaskPriority | null>(null);
  const [assigneeId, setAssigneeId] = useState<string | null>(null);
  const [students, setStudents] = useState<PersonView[] | null>(null);
  const [studentError, setStudentError] = useState<string | null>(null);
  const [page, setPage] = useState(1);
  const [creating, setCreating] = useState(false);
  const createLabel = manager ? "交办任务" : "新建任务";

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
  }, [session?.effective.personId, manager]);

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
            setPage(1);
          },
          match: (task, query) => task.title.toLocaleLowerCase().includes(query.toLocaleLowerCase()),
        }}
        filter={(task) =>
          (!status || task.status === status) &&
          (!priority || task.priority === priority) &&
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
                        setPage(1);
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
                      setPage(1);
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
                      setPage(1);
                    }}
                  />
                </>
              }
              end={
                canCreate && (
                  <Button tone="accent" variant="solid" onClick={() => setCreating(true)}>
                    {createLabel}
                  </Button>
                )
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
            trailing={<TaskState task={task} />}
          />
        )}
      />
      {creating && <CreateTaskDialog manager={manager} title={createLabel} close={() => setCreating(false)} />}
    </PageLayout>
  );
}

function CreateTaskDialog({ manager, title, close }: { manager: boolean; title: string; close: () => void }) {
  const formId = useId();
  const [draft, setDraft] = useState(emptyTask);
  const [candidates, setCandidates] = useState<Candidate[]>([]);
  const [assigneeId, setAssigneeId] = useState<string | null>(null);
  const [candidateError, setCandidateError] = useState("");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!manager) return;
    const controller = new AbortController();
    async function loadCandidates() {
      try {
        const result = await listStudentCandidates(controller.signal);
        if (result.data) setCandidates(result.data);
        else setCandidateError(errorMessage(result.error, "无法读取执行人候选"));
      } catch {
        if (!controller.signal.aborted) setCandidateError("无法读取执行人候选");
      }
    }
    void loadCandidates();
    return () => controller.abort();
  }, [manager]);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (saving) return;
    if (!draft.title.trim() || (manager && !assigneeId)) {
      setError(manager && !assigneeId ? "请选择执行人" : "请填写任务标题");
      return;
    }
    setError("");
    setSaving(true);
    try {
      const result = await api.POST("/api/tasks", {
        params: { header: originHeader() },
        body: { ...draft, ...(manager && assigneeId && { assigneeId }) },
      });
      if (!result.data) {
        setError(errorMessage(result.error, "无法创建任务"));
        return;
      }
      close();
      navigate(`/tasks/${result.data.task.id}`);
    } catch {
      setError("无法创建任务");
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog open onOpenChange={(open) => { if (!open && !saving) close(); }} title={title} footer={
      <div className="lt-row">
        <Button disabled={saving} variant="ghost" onClick={close}>取消</Button>
        <Button form={formId} type="submit" tone="accent" variant="solid" loading={saving}>创建任务</Button>
      </div>
    }>
      <Form id={formId} className="lt-stack" onSubmit={submit}>
        {(error || candidateError) && <Alert tone="error" title={error || candidateError} />}
        {manager && (
          <Form.Item label="执行人" required>
            <Select
              searchable
              label="执行人"
              placeholder="选择执行人"
              value={assigneeId}
              onValueChange={setAssigneeId}
              options={candidates.map((person) => ({
                value: person.id,
                label: candidates.some((other) => other.id !== person.id && other.name === person.name)
                  ? `${person.name}（${person.id.slice(0, 6)}）`
                  : person.name,
              }))}
            />
          </Form.Item>
        )}
        <TaskFields value={draft} onChange={setDraft} showDueDate />
      </Form>
    </Dialog>
  );
}
