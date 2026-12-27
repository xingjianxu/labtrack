import type { operations } from "@labtrack/api-client";
import { confirmationOptions, dispositionLabels, independentTopicOption, priorityOptions, statusOptions } from "./TaskFields";

export type Query = NonNullable<operations["listTaskSummaries"]["parameters"]["query"]>;
export type TaskSearch = Omit<Query, "offset" | "limit" | "independent"> & { page?: number; transferRequestId?: string };
export const stateOptions = [...statusOptions, ...Object.entries(dispositionLabels).map(([value, label]) => ({ value, label }))];
export const deadlineOptions = [{ value: "today", label: "今日到期" }, { value: "overdue", label: "已超期" }];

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
