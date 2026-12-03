import { useEffect, useId, useState, type FormEvent } from "react";
import { Alert, Button, Dialog, Empty, Form, PageLayout, Select, Spinner, Table } from "@bixlab/mtone";
import type { components } from "@labtrack/api-client";
import { api, errorMessage, originHeader } from "../../lib/api";
import { useSession } from "../auth/session";
import { navigate } from "../../lib/navigation";
import { listStudentCandidates } from "../people/queries";
import { canManageTasks, emptyTask, priorityLabels, TaskFields, TaskState, type Task } from "./TaskFields";

type Candidate = components["schemas"]["PersonRef"];

export function TasksPage() {
  const { session } = useSession();
  const manager = canManageTasks(session?.effective);
  const [tasks, setTasks] = useState<Task[]>();
  const [error, setError] = useState("");
  const [creating, setCreating] = useState(false);
  const createLabel = manager ? "交办任务" : "新建任务";

  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      try {
        const result = await api.GET("/api/tasks", { signal: controller.signal });
        if (result.data) setTasks(result.data);
        else setError(errorMessage(result.error, "无法读取任务"));
      } catch {
        if (!controller.signal.aborted) setError("无法读取任务");
      }
    }
    void load();
    return () => controller.abort();
  }, []);

  return (
    <PageLayout
      title="任务"
      bordered={false}
      actions={(manager || session?.effective.kind === "student") && (
        <Button tone="accent" variant="solid" onClick={() => setCreating(true)}>{createLabel}</Button>
      )}
    >
      {error ? <Alert tone="error" title={error} /> : !tasks ? <Spinner label="加载任务" /> : tasks.length === 0 ? (
        <Empty title="暂无任务" />
      ) : (
        <div className="lt-table-wrap">
          <Table highlightOnHover>
            <thead>
              <tr>
                <th>标题</th>
                {manager && <th>执行人</th>}
                <th>状态</th>
                <th>优先级</th>
                <th>截止日期</th>
              </tr>
            </thead>
            <tbody>
              {tasks.map((task) => (
                <tr key={task.id}>
                  <td><Button variant="ghost" onClick={() => navigate(`/tasks/${task.id}`)}>{task.title}</Button></td>
                  {manager && <td>{task.assignee.name}</td>}
                  <td><TaskState task={task} /></td>
                  <td>{priorityLabels[task.priority]}</td>
                  <td>{task.dueDate ?? "—"}</td>
                </tr>
              ))}
            </tbody>
          </Table>
        </div>
      )}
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
