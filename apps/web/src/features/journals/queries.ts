import { useCallback, useEffect, useState } from "react";
import type { operations } from "@labtrack/api-client";
import { api, errorMessage, originHeader } from "../../lib/api";

export type JournalListQuery = NonNullable<operations["listJournals"]["parameters"]["query"]>;
export type JournalList = operations["listJournals"]["responses"][200]["content"]["application/json"];
export type JournalDetail = operations["getJournal"]["responses"][200]["content"]["application/json"];
export type JournalSummary = JournalList["items"][number];
export type JournalStudent = JournalList["students"][number];
export type JournalComment = JournalDetail["comments"][number];
export type JournalRequest = JournalDetail["requests"][number];
export type JournalTarget = { studentId: string; date: string };

export const journalResource = "/api/journals/{studentId}/{date}";
export const journalTasksResource = "/api/journals/{studentId}/{date}/tasks";

export function activeJournalRequest(detail: JournalDetail) {
  if (detail.state !== "editing") return;
  return detail.requests.find((request) => request.status === "approved" && request.endedAt === null);
}

export function journalHref(studentId: string, date: string) {
  return `/journals?${new URLSearchParams({ studentId, date })}`;
}

export function journalWriteParams(path: JournalTarget) {
  return { header: originHeader(), path };
}

export const journalDateTime = new Intl.DateTimeFormat("zh-CN", {
  timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit", day: "2-digit",
  hour: "2-digit", minute: "2-digit", hourCycle: "h23",
});

export const journalTime = new Intl.DateTimeFormat("zh-CN", {
  timeZone: "Asia/Shanghai", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
});

const dateLabel = new Intl.DateTimeFormat("zh-CN", {
  timeZone: "UTC", month: "long", day: "numeric",
});

export function formatJournalDate(date: string) {
  return dateLabel.format(new Date(date + "T00:00:00Z"));
}

export function isJournalDate(value: unknown): value is string {
  if (typeof value !== "string" || !/^[1-9]\d{3}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(value + "T00:00:00Z");
  return Number.isFinite(date.valueOf()) && date.toISOString().slice(0, 10) === value;
}

export function shiftJournalDate(date: string, days: number) {
  const value = new Date(date + "T00:00:00Z");
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
}

export function shiftJournalMonth(date: string, months: number) {
  const value = new Date(date.slice(0, 7) + "-01T00:00:00Z");
  value.setUTCMonth(value.getUTCMonth() + months);
  return value.toISOString().slice(0, 10);
}

type QueryResult<T> = { data?: T; error?: string };

function useJournalRead<T>(
  load: (signal: AbortSignal) => Promise<{ data?: T; error?: unknown }>,
  refresh: number | string,
  fallback: string,
): QueryResult<T> & { current?: boolean } {
  const [result, setResult] = useState<QueryResult<T> & { source: typeof load; refresh?: typeof refresh }>();
  useEffect(() => {
    const controller = new AbortController();
    setResult((previous) => previous?.source === load
      ? { source: load, data: previous.data }
      : undefined);
    function apply(next: QueryResult<T>) {
      if (controller.signal.aborted) return;
      setResult((previous) => ({
        source: load,
        refresh,
        data: next.data ?? (previous?.source === load ? previous.data : undefined),
        error: next.error,
      }));
    }
    void load(controller.signal).then((response) => {
      if (response.data) apply({ data: response.data });
      else apply({ error: errorMessage(response.error, fallback) });
    }).catch(() => apply({ error: fallback }));
    return () => controller.abort();
  }, [load, refresh, fallback]);
  return result?.source === load ? { ...result, current: result.refresh === refresh } : {};
}

export function useJournalList(query: JournalListQuery, refresh: number) {
  const { studentId, from, to, q, pending, offset, limit } = query;
  const load = useCallback((signal: AbortSignal) => api.GET("/api/journals", {
    params: { query: { studentId, from, to, q, pending, offset, limit } }, signal,
  }), [studentId, from, to, q, pending, offset, limit]);
  return useJournalRead(load, refresh, "无法读取实验日志");
}

export function useJournalDetail({ studentId, date }: JournalTarget, retry: number) {
  const load = useCallback((signal: AbortSignal) => api.GET(journalResource, {
    params: { path: { studentId, date } }, signal,
  }), [studentId, date]);
  return useJournalRead(load, retry, "无法读取日志详情");
}

export function useJournalTaskLinks({ studentId, date }: JournalTarget, refresh: string) {
  const load = useCallback(async (signal: AbortSignal) => {
    const [links, tasks] = await Promise.all([
      api.GET(journalTasksResource, { params: { path: { studentId, date } }, signal }),
      api.GET("/api/tasks", { signal }),
    ]);
    if (!links.data) return { error: links.error };
    if (!tasks.data) return { error: tasks.error };
    return { data: { taskIds: links.data.taskIds, tasks: tasks.data } };
  }, [studentId, date]);
  return useJournalRead(load, refresh, "无法读取关联任务");
}

export function useJournalDay(date: string, refresh: number) {
  const load = useCallback(async (signal: AbortSignal) => {
    const limit = 500;
    const fetchPage = (offset: number) => api.GET("/api/journals", {
      params: { query: { from: date, to: date, offset, limit } }, signal,
    });
    const result = await fetchPage(0);
    if (!result.data || result.data.total <= limit) return result;

    const pages = await Promise.all(Array.from(
      { length: Math.ceil(result.data.total / limit) - 1 },
      (_, index) => fetchPage((index + 1) * limit),
    ));
    const items = [...result.data.items];
    for (const page of pages) {
      if (!page.data) return { error: page.error };
      items.push(...page.data.items);
    }
    return { data: { ...result.data, items } };
  }, [date]);
  return useJournalRead<JournalList>(load, refresh, "无法读取当天的实验日志");
}
