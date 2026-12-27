import { Button, Select } from "@bixlab/mtone";
import type { BoardQuery } from "./queries";

type TodoFilter = NonNullable<BoardQuery["todo"]>;
type AttentionFilter = NonNullable<BoardQuery["attention"]>;

const todoLabels: Record<TodoFilter, string> = {
  all: "全部待办",
  topic_confirmation: "待确认课题",
  task_confirmation: "待确认任务",
  task_topic_request: "待审任务转入",
  pending_review: "待验收",
  deadline_change: "改期待审",
  report_review: "待阅周报",
  thesis_request: "待审题目",
  journal_edit: "待审日志修改",
};

const attentionLabels: Record<AttentionFilter, string> = {
  all: "全部提醒",
  overdue: "任务超期",
  no_progress: "两周暂无关键进展",
  missing_report: "缺周报",
  verify_progress: "待核实进展",
  repeated_plan: "有延续计划",
  no_arrangement: "暂无工作安排",
};

export const todoLabel = (kind: TodoFilter | "overdue" | "missing_report") =>
  kind === "overdue" ? "超期" : kind === "missing_report" ? "缺周报" : todoLabels[kind];

export const alertLabel = (reason: "no_progress" | "missing_report" | "verify_progress") => attentionLabels[reason];

export function boardTodo(value: unknown): TodoFilter | undefined {
  return typeof value === "string" && Object.hasOwn(todoLabels, value) ? value as TodoFilter : undefined;
}

export function boardAttention(value: unknown): AttentionFilter | undefined {
  return typeof value === "string" && Object.hasOwn(attentionLabels, value) ? value as AttentionFilter : undefined;
}

export function BoardFilters({ todo, attention, change }: {
  todo?: TodoFilter;
  attention?: AttentionFilter;
  change: (query: BoardQuery) => void;
}) {
  return (
    <div className="lt-row">
      <div className="lt-research-board-views" role="group" aria-label="工作台视图">
        <Button size="sm" aria-pressed={!todo && !attention} variant={todo || attention ? "ghost" : "solid"} tone="accent"
          onClick={() => change({ todo: undefined, attention: undefined })}>全部学生</Button>
        <Button size="sm" aria-pressed={Boolean(todo)} variant={todo ? "solid" : "ghost"} tone="accent"
          onClick={() => change({ todo: todo ?? "all", attention: undefined })}>我的待办</Button>
        <Button size="sm" aria-pressed={Boolean(attention)} variant={attention ? "solid" : "ghost"} tone="accent"
          onClick={() => change({ todo: undefined, attention: attention ?? "all" })}>需要关注</Button>
      </div>
      {todo && <Select label="待办类型" value={todo}
        options={Object.entries(todoLabels).map(([value, label]) => ({ value, label }))}
        onValueChange={(value) => change({ todo: boardTodo(value) ?? "all" })} />}
      {attention && <Select label="关注原因" value={attention}
        options={Object.entries(attentionLabels).map(([value, label]) => ({ value, label }))}
        onValueChange={(value) => change({ attention: boardAttention(value) ?? "all" })} />}
    </div>
  );
}
