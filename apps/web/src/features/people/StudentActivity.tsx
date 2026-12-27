import { PageLink as Link } from "../../lib/page-link";
import { useEffect, useState } from "react";
import {
  Alert, Button, Card, DatePicker, Empty, Form, Spinner, Text, Timeline,
} from "@bixlab/mtone";
import type { components } from "@labtrack/api-client";
import { api, errorMessage } from "../../lib/api";
import { PRESENTATION_KIND_LABELS } from "../meetings/presentation-kind";
import { statusLabels } from "../tasks/TaskFields";

const pageSize = 30;
type Page = components["schemas"]["StudentActivityPage"];
type Entry = Page["entries"][number];

function source(entry: Entry) {
  if (entry.kind === "presentation") return `/presentations/${entry.id}`;
  const anchor = entry.kind === "task_log" ? "log" : "event";
  return `/tasks/${entry.taskId}#${anchor}-${entry.id}`;
}

function description(entry: Entry) {
  switch (entry.kind) {
    case "task_log":
      return "进度日志";
    case "task_status":
      return `${statusLabels[entry.beforeStatus]} → ${statusLabels[entry.afterStatus]}`;
    case "presentation": {
      const kind = PRESENTATION_KIND_LABELS[entry.presentationKind];
      return entry.score === undefined ? kind : `${kind} · ${entry.score} 分`;
    }
  }
}

export function StudentActivity({ personId }: { personId: string }) {
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [query, setQuery] = useState({ from: "", to: "", offset: 0 });
  const [page, setPage] = useState<Page>();
  const [error, setError] = useState("");

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    async function load() {
      try {
        const result = await api.GET("/api/people/{personId}/activity", {
          params: {
            path: { personId },
            query: { from: query.from || undefined, to: query.to || undefined, limit: pageSize, offset: query.offset },
          },
          signal,
        });
        if (signal.aborted) return;
        if (result.data) setPage(result.data);
        else setError(errorMessage(result.error, "无法读取工作动态"));
      } catch {
        if (!signal.aborted) setError("无法读取工作动态");
      }
    }
    void load();
    return () => controller.abort();
  }, [personId, query]);

  function apply(next: typeof query) {
    setPage(undefined);
    setError("");
    setQuery(next);
  }

  const nextOffset = page?.nextOffset ?? null;
  return (
    <Card title="工作动态">
      <div className="lt-stack">
        <Form className="lt-row" onSubmit={(event) => {
          event.preventDefault();
          apply({ from, to, offset: 0 });
        }}>
          <DatePicker label="开始日期" placeholder="开始日期" value={from} onValueChange={setFrom} clearable />
          <DatePicker label="结束日期" placeholder="结束日期" value={to} onValueChange={setTo} clearable />
          <Button type="submit" variant="solid" tone="accent">筛选</Button>
          {(from || to || query.from || query.to) && (
            <Button type="button" variant="ghost" onClick={() => {
              setFrom("");
              setTo("");
              apply({ from: "", to: "", offset: 0 });
            }}>重置</Button>
          )}
        </Form>
        {error ? <Alert tone="error" title={error} /> : !page ? <Spinner label="加载工作动态" /> : (
          <>
            {page.entries.length === 0 ? <Empty title="暂无工作动态" /> : (
              <Timeline timeWidth="6em" items={page.entries.map((entry) => ({
                key: `${entry.kind}-${entry.id}`,
                time: <time dateTime={entry.date}>{entry.date}</time>,
                title: <Link href={source(entry)}>{entry.title}</Link>,
                content: <Text muted>{description(entry)}</Text>,
              }))} />
            )}
            {(query.offset > 0 || nextOffset !== null) && (
              <div className="lt-row">
                {query.offset > 0 && (
                  <Button variant="outline" onClick={() => apply({ ...query, offset: query.offset - pageSize })}>上一页</Button>
                )}
                {nextOffset !== null && (
                  <Button variant="outline" onClick={() => apply({ ...query, offset: nextOffset })}>下一页</Button>
                )}
              </div>
            )}
          </>
        )}
      </div>
    </Card>
  );
}
