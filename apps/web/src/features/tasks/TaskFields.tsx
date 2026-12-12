import { DatePicker, Form, Input, Select, Tag } from "@bixlab/mtone";
import type { components } from "@labtrack/api-client";
import type { ActorInfo } from "../../lib/api";

export type Task = components["schemas"]["TaskView"];
export type TaskDetail = components["schemas"]["TaskDetail"];
export type TaskStatus = components["schemas"]["TaskStatus"];
export type TaskPriority = components["schemas"]["TaskPriority"];

export const statusLabels: Record<TaskStatus, string> = {
  not_started: "待开始",
  in_progress: "进行中",
  pending_review: "待验收",
  returned: "已退回",
  completed: "已完成",
};

export const statusOptions = (Object.entries(statusLabels) as [TaskStatus, string][]).map(([value, label]) => ({
  value,
  label,
}));

export const priorityLabels: Record<TaskPriority, string> = {
  low: "低",
  medium: "中",
  high: "高",
};

export const priorityOptions = (Object.entries(priorityLabels) as [TaskPriority, string][]).map(([value, label]) => ({
  value,
  label,
}));

export function canManageTasks(actor?: ActorInfo) {
  return actor?.kind === "advisor" || Boolean(actor?.roles.includes("admin"));
}

export function canBrowseTasks(actor?: ActorInfo) {
  return canManageTasks(actor) || actor?.kind === "student";
}

export type TaskDraft = Pick<Task, "title" | "description" | "priority" | "dueDate">;

export const emptyTask: TaskDraft = {
  title: "",
  description: "",
  priority: "medium",
  dueDate: null,
};

export function TaskFields({
  value,
  onChange,
  showDueDate,
}: {
  value: TaskDraft;
  onChange: (next: TaskDraft) => void;
  showDueDate: boolean;
}) {
  return (
    <>
      <Form.Item label="标题" required>
        <Input
          aria-label="标题"
          required
          value={value.title}
          onChange={(event) => onChange({ ...value, title: event.target.value })}
        />
      </Form.Item>
      <Form.Item label="说明">
        <Input.TextArea
          aria-label="说明"
          value={value.description}
          onChange={(event) => onChange({ ...value, description: event.target.value })}
        />
      </Form.Item>
      <div className="lt-form-grid">
        <Form.Item label="优先级">
          <Select
            value={value.priority}
            options={priorityOptions}
            onValueChange={(priority) => onChange({ ...value, priority: priority as TaskPriority })}
          />
        </Form.Item>
        {showDueDate && (
          <Form.Item label="截止日期">
            <DatePicker
              label="截止日期"
              clearable
              value={value.dueDate ?? ""}
              onValueChange={(dueDate) => onChange({ ...value, dueDate: dueDate || null })}
            />
          </Form.Item>
        )}
      </div>
    </>
  );
}

export function TaskState({ task }: { task: Task }) {
  return (
    <span className="lt-row">
      <Tag tone={task.status === "completed" ? "success" : task.status === "pending_review" ? "info" : "neutral"}>
        {statusLabels[task.status]}
      </Tag>
      {task.overdue && <Tag tone="error">已超期</Tag>}
    </span>
  );
}
