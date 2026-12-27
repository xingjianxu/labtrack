import { useEffect, useMemo, useState } from "react";
import { DatePicker, Form, Input, Select, Tag } from "@bixlab/mtone";
import type { components } from "@labtrack/api-client";
import { errorMessage, type ActorInfo } from "../../lib/api";
import { listResearchHistory } from "../people/queries";
import { listTopics, type Topic } from "../topics/queries";

export type TaskSummary = components["schemas"]["TaskSummary"];
export type Task = components["schemas"]["TaskView"];
export type TaskDetail = components["schemas"]["TaskDetail"];
export type TaskStatus = components["schemas"]["TaskStatus"];
export type TaskPriority = components["schemas"]["TaskPriority"];
export type TaskConfirmationState = components["schemas"]["TaskConfirmation"];
export type TaskDispositionState = components["schemas"]["TaskDispositionState"];

export const dispositionLabels = {
  paused: "已暂缓",
  stopped: "已终止",
  merged: "已合并",
  planned: "已转周计划",
} satisfies Record<Exclude<TaskDispositionState, "active">, string>;

export function canTransferTask(task: Pick<Task, "disposition">) {
  return task.disposition.state === "active" || task.disposition.state === "paused";
}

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

export const confirmationLabels: Record<TaskConfirmationState, string> = {
  pending: "待确认",
  confirmed: "已确认",
  declined: "未采纳",
};

export const confirmationOptions = Object.entries(confirmationLabels).map(([value, label]) => ({ value, label }));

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

export function useTaskTopics(enabled: boolean, ownerId?: string) {
  const [result, setResult] = useState<{ ownerId?: string; topics?: Topic[]; error?: string }>();
  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    const { signal } = controller;
    void listTopics(ownerId, signal).then(({ data, error }) => {
      if (!signal.aborted) setResult(data ? { ownerId, topics: data } : { ownerId, error: errorMessage(error, "无法读取课题") });
    }).catch(() => {
      if (!signal.aborted) setResult({ ownerId, error: "无法读取课题" });
    });
    return () => controller.abort();
  }, [enabled, ownerId]);
  return enabled && result?.ownerId === ownerId ? result : undefined;
}

type AssignableTopic = Pick<components["schemas"]["ResearchOverviewTopic"], "id" | "title" | "role">;

export function useAssignableTaskTopics(assigneeId?: string) {
  const request = useMemo(() => assigneeId ? { assigneeId } : undefined, [assigneeId]);
  const [result, setResult] = useState<{
    request: NonNullable<typeof request>; topics?: AssignableTopic[]; error?: string;
  }>();

  useEffect(() => {
    if (!request) return;
    const controller = new AbortController();
    const { signal } = controller;
    void listResearchHistory(request.assigneeId, { view: "overview" }, signal).then(({ data, error }) => {
      if (signal.aborted) return;
      if (data?.overview) {
        const topics = data.overview.topics.filter((topic) => topic.state === "active")
          .map(({ id, title, role }) => ({ id, title, role }));
        setResult({ request, topics });
      } else {
        setResult({ request, error: errorMessage(error, "无法读取课题") });
      }
    }).catch(() => {
      if (!signal.aborted) setResult({ request, error: "无法读取课题" });
    });
    return () => controller.abort();
  }, [request]);

  return result?.request === request ? result : undefined;
}

export const independentTopicOption = { value: "independent", label: "独立任务" };

export function taskTopicOptions(topics: Array<Pick<Topic, "id" | "title">>) {
  const counts = new Map<string, number>();
  for (const { title } of topics) counts.set(title, (counts.get(title) ?? 0) + 1);
  return topics.map(({ id, title }) => ({
    value: id,
    label: counts.get(title) === 1 ? title : `${title}（${id.slice(0, 6)}）`,
  }));
}

export function TaskTopicField({ topics, value, onChange, loading }: {
  topics: Array<Pick<Topic, "id" | "title">>;
  value: string | null | undefined;
  onChange: (topicId: string | null) => void;
  loading: boolean;
}) {
  return <Form.Item label="课题">
    <Select label="课题" placeholder="选择课题" searchable disabled={loading} aria-busy={loading}
      options={[independentTopicOption, ...taskTopicOptions(topics)]}
      value={value === null ? independentTopicOption.value : value ?? null}
      onValueChange={(selected) => onChange(selected === independentTopicOption.value ? null : selected)} />
  </Form.Item>;
}

export type TaskDraft = Pick<Task, "title" | "description" | "expectedOutcome" | "priority" | "dueDate">;

export const emptyTask: TaskDraft = {
  title: "",
  description: "",
  expectedOutcome: "",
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
      <Form.Item label="预期成果">
        <Input.TextArea
          aria-label="预期成果"
          value={value.expectedOutcome}
          onChange={(event) => onChange({ ...value, expectedOutcome: event.target.value })}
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

export function TaskState({ task, showConfirmation = true, showDeadline = true, awaitingOnTime = false }: {
  task: Pick<Task, "disposition" | "status" | "confirmation" | "dueToday" | "overdue">;
  showDeadline?: boolean;
  showConfirmation?: boolean;
  awaitingOnTime?: boolean;
}) {
  if (task.disposition.state !== "active") {
    return <Tag tone={task.disposition.state === "paused" ? "warning" : "neutral"}>{dispositionLabels[task.disposition.state]}</Tag>;
  }
  if (task.confirmation === "declined" && showConfirmation) {
    return <Tag tone="neutral">{confirmationLabels.declined}</Tag>;
  }
  return (
    <span className="lt-row">
      <Tag tone={task.status === "completed" ? "success" : task.status === "pending_review" ? "info" : "neutral"}>
        {awaitingOnTime ? "按期提交，等待验收" : statusLabels[task.status]}
      </Tag>
      {showConfirmation && task.confirmation === "pending" && <Tag tone="warning">{confirmationLabels.pending}</Tag>}
      {showDeadline && task.dueToday && <Tag tone="warning">今日到期</Tag>}
      {showDeadline && task.overdue && <Tag tone="error">已超期</Tag>}
    </span>
  );
}
