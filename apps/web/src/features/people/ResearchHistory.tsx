import { useEffect, useState } from "react";
import {
  Alert, Button, Card, DatePicker, Empty, Form, Link, Select, Spinner, Text, Timeline,
} from "@bixlab/mtone";
import { errorMessage } from "../../lib/api";
import { journalHref } from "../journals/queries";
import { PRESENTATION_KIND_LABELS } from "../meetings/presentation-kind";
import { reportHref } from "../reports/queries";
import { ResearchOverview } from "./ResearchOverview";
import { listResearchHistory, type ResearchHistoryQuery, type ResearchPage } from "./queries";

type Entry = ResearchPage["entries"][number];

const pageSize = 30;
const initialQuery: ResearchHistoryQuery = {};
const loadError = "无法读取科研档案";

const kindOptions: Array<{ value: Entry["kind"]; label: string }> = [
  { value: "task_event", label: "任务事件" },
  { value: "task_log", label: "任务日志" },
  { value: "journal", label: "实验日志" },
  { value: "presentation", label: "组会汇报" },
  { value: "progress", label: "关键进展" },
  { value: "guidance", label: "指导记录" },
];

const eventLabels: Record<string, string> = {
  created: "创建任务",
  updated: "更新任务",
  status_changed: "更改任务状态",
  deadline_requested: "申请改期",
  deadline_approved: "批准改期",
  deadline_rejected: "驳回改期",
  reassigned: "转派任务",
  log_created: "新增日志",
  log_updated: "更新日志",
  log_deleted: "删除日志",
  log_version_deleted: "删除日志快照",
  attachment_added: "添加附件",
  attachment_replaced: "替换附件",
  attachment_unlinked: "撤下附件",
};

function source(entry: Entry, personId: string): { href: string; label?: string } {
  switch (entry.kind) {
    case "task_event":
      return { href: `/tasks/${entry.source.taskId}#event-${entry.id}`, label: eventLabels[entry.source.eventKind] ?? "任务事件" };
    case "task_log":
      return { href: `/tasks/${entry.source.taskId}#log-${entry.id}`, label: "进度日志" };
    case "journal":
      return { href: journalHref(entry.source.studentId, entry.date) };
    case "presentation":
      return { href: `/presentations/${entry.id}`, label: PRESENTATION_KIND_LABELS[entry.source.presentationKind] };
    case "progress":
      return { href: reportHref(personId, entry.source.weekStart), label: "关键进展" };
    case "guidance":
      return { href: `/guidance?id=${entry.source.guidanceId}` };
  }
}

export function ResearchHistory({ personId }: { personId: string }) {
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [topicId, setTopicId] = useState<string | null>(null);
  const [kind, setKind] = useState<string | null>(null);
  const [query, setQuery] = useState(initialQuery);
  const [topics, setTopics] = useState<ResearchPage["overview"]["topics"]>([]);
  const [{ page, error }, setResult] = useState<{ page?: ResearchPage; error?: string }>({});

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    async function load() {
      try {
        const result = await listResearchHistory(personId, {
          ...query,
          limit: pageSize,
        }, signal);
        if (signal.aborted) return;
        if (result.data) {
          setTopics(result.data.overview.topics);
          setResult({ page: result.data });
        } else {
          if ([401, 403, 404].includes(result.response.status)) {
            setTopics([]);
            setTopicId(null);
          }
          setResult({ error: errorMessage(result.error, loadError) });
        }
      } catch {
        if (!signal.aborted) setResult({ error: loadError });
      }
    }
    void load();
    return () => controller.abort();
  }, [personId, query]);

  function apply(next: typeof query) {
    setResult({});
    setQuery(next);
  }

  const offset = query.offset ?? 0;
  const nextOffset = page?.nextOffset ?? null;
  return (
    <>
      {page && <ResearchOverview personId={personId} overview={page.overview} />}
      <section aria-label="科研档案">
        <Card title="科研档案">
          <div className="lt-stack">
            <Form className="lt-row" onSubmit={(event) => {
              event.preventDefault();
              apply({
                from: from || undefined, to: to || undefined, topicId: topicId ?? undefined,
                kind: kindOptions.find((option) => option.value === kind)?.value,
              });
            }}>
              <DatePicker label="开始日期" placeholder="开始日期" value={from} onValueChange={setFrom} clearable />
              <DatePicker label="结束日期" placeholder="结束日期" value={to} onValueChange={setTo} clearable />
              <Select label="课题" placeholder="全部课题" clearable searchable value={topicId} onValueChange={setTopicId}
                options={topics.map((topic) => ({ value: topic.id, label: topic.title }))} />
              <Select label="记录类型" placeholder="全部类型" clearable value={kind} onValueChange={setKind} options={kindOptions} />
              <Button type="submit" variant="solid" tone="accent">筛选</Button>
              {(from || to || topicId || kind || query.from || query.to || query.topicId || query.kind) && (
                <Button type="button" variant="ghost" onClick={() => {
                  setFrom("");
                  setTo("");
                  setTopicId(null);
                  setKind(null);
                  apply({ ...initialQuery });
                }}>重置</Button>
              )}
            </Form>
            {error ? <Alert tone="error" title={error}
              action={<Button size="sm" onClick={() => apply({ ...query })}>重试</Button>} /> : !page ? <Spinner label="加载科研档案" /> : (
              <>
                {page.entries.length === 0 ? <Empty title="此期间暂无科研记录" /> : (
                  <Timeline timeWidth="6em" items={page.entries.map((entry) => {
                    const { href, label } = source(entry, personId);
                    return {
                      key: `${entry.kind}-${entry.id}`,
                      time: <time dateTime={entry.date}>{entry.date}</time>,
                      title: <Link href={href}>{entry.title}</Link>,
                      content: label && <Text muted>{label}</Text>,
                    };
                  })} />
                )}
                {(offset > 0 || nextOffset !== null) && (
                  <div className="lt-row">
                    {offset > 0 && (
                      <Button variant="outline" onClick={() => apply({ ...query, offset: offset - pageSize })}>上一页</Button>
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
      </section>
    </>
  );
}
