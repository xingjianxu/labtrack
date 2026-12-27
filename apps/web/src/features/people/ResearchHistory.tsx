import { useEffect, useMemo, useRef, useState } from "react";
import {
  Alert, Button, Card, DatePicker, Empty, Form, Icon, Select, Spinner, Text, Timeline, Title,
} from "@bixlab/mtone";
import { CalendarClock, ClipboardList, NotebookPen, Presentation, TrendingUp } from "lucide-react";
import { PageLink as Link } from "../../lib/page-link";
import { errorMessage } from "../../lib/api";
import { navigate, useRoute } from "../../lib/navigation";
import { useSession } from "../auth/session";
import { journalHref } from "../journals/queries";
import { PRESENTATION_KIND_LABELS } from "../meetings/presentation-kind";
import { reportHref } from "../reports/queries";
import { ResearchOverview } from "./ResearchOverview";
import { listResearchHistory, type ResearchHistoryQuery, type ResearchOverviewData, type ResearchPage } from "./queries";

type Entry = ResearchPage["entries"][number];

const pageSize = 30;
const loadError = "无法读取科研档案";

const kindOptions: Array<{ value: Entry["kind"]; label: string }> = [
  { value: "task_event", label: "任务事件" },
  { value: "task_log", label: "任务日志" },
  { value: "journal", label: "实验日志" },
  { value: "presentation", label: "组会汇报" },
  { value: "progress", label: "关键进展" },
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
  }
}

const filterKeys = ["from", "to", "topicId", "kind", "offset"] as const;
const entryIcons = { task_event: CalendarClock, task_log: ClipboardList, journal: NotebookPen, presentation: Presentation, progress: TrendingUp };
const denied = (status: number) => status === 401 || status === 403 || status === 404;

function historyQuery(search: string): ResearchHistoryQuery {
  const params = new URLSearchParams(search);
  const date = (field: string) => {
    const value = params.get(field);
    return value && /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : undefined;
  };
  const topicId = params.get("topicId") ?? "";
  const offset = Number(params.get("offset"));
  return {
    from: date("from"), to: date("to"),
    topicId: /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(topicId) ? topicId : undefined,
    kind: kindOptions.find(({ value }) => value === params.get("kind"))?.value,
    offset: Number.isSafeInteger(offset) && offset > 0 ? offset : undefined,
  };
}

export function ResearchHistory({ personId }: { personId: string }) {
  const { session } = useSession();
  if (!session) return null;
  const identity = [session.real.accountId, session.effective.accountId, session.effective.kind,
    session.effective.inGroup, session.effective.roles.join(","), session.access, personId].join(":");
  return <ResearchRecord key={identity} personId={personId} />;
}

function ResearchRecord({ personId }: { personId: string }) {
  const route = useRoute();
  const query = useMemo(() => historyQuery(route.search), [route.search]);
  const [from, setFrom] = useState(query.from ?? "");
  const [to, setTo] = useState(query.to ?? "");
  const [topicId, setTopicId] = useState<string | null>(query.topicId ?? null);
  const [kind, setKind] = useState<string | null>(query.kind ?? null);
  const [revision, setRevision] = useState(0);
  const [overview, setOverview] = useState<ResearchOverviewData>();
  const [overviewError, setOverviewError] = useState<{ message: string; denied?: boolean }>();
  const [overviewRevision, setOverviewRevision] = useState(0);
  const overviewRequest = useRef<AbortController>(null);
  // A successful history read can restore the cleared overview after browser navigation.
  const overviewNeedsRecheck = useRef(false);
  const [result, setResult] = useState<{ query: ResearchHistoryQuery; page?: ResearchPage; error?: string; denied?: boolean }>();

  useEffect(() => {
    setFrom(query.from ?? "");
    setTo(query.to ?? "");
    setTopicId(query.topicId ?? null);
    setKind(query.kind ?? null);
  }, [query.from, query.to, query.topicId, query.kind]);

  useEffect(() => {
    if (overviewNeedsRecheck.current) return;
    const controller = new AbortController();
    overviewRequest.current = controller;
    const { signal } = controller;
    void listResearchHistory(personId, { view: "overview" }, signal).then((response) => {
      if (signal.aborted) return;
      if (response.data?.overview) {
        setOverview(response.data.overview);
        setOverviewError(undefined);
      } else {
        const blocked = denied(response.response.status);
        if (blocked) overviewNeedsRecheck.current = true;
        setOverview(undefined);
        setOverviewError({ message: errorMessage(response.error, loadError), denied: blocked });
      }
    }).catch(() => {
      if (!signal.aborted) setOverviewError({ message: loadError });
    });
    return () => controller.abort();
  }, [personId, overviewRevision]);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    void listResearchHistory(personId, { ...query, limit: pageSize, view: "history" }, signal).then((response) => {
      if (signal.aborted) return;
      if (response.data) {
        if (overviewNeedsRecheck.current) {
          overviewNeedsRecheck.current = false;
          setOverviewRevision((value) => value + 1);
        }
        setResult({ query, page: response.data });
      } else {
        const blocked = denied(response.response.status);
        if (blocked) {
          overviewNeedsRecheck.current = true;
          overviewRequest.current?.abort();
          setOverview(undefined);
          setOverviewError(undefined);
          setTopicId(null);
        }
        setResult({ query, denied: blocked, error: errorMessage(response.error, loadError) });
      }
    }).catch(() => {
      if (!signal.aborted) setResult({ query, error: loadError });
    });
    return () => controller.abort();
  }, [personId, query, revision]);

  function apply(next: ResearchHistoryQuery) {
    if (overviewError && !overviewError.denied) {
      setOverview(undefined);
      setOverviewRevision((value) => value + 1);
    }
    const params = new URLSearchParams(route.search);
    for (const key of filterKeys) {
      const value = next[key];
      if (value === undefined) params.delete(key);
      else params.set(key, String(value));
    }
    const search = params.toString();
    setResult(undefined);
    if (search === route.search.slice(1)) setRevision((value) => value + 1);
    else navigate(route.pathname + (search ? `?${search}` : "") + route.hash);
  }

  const current = result?.query === query ? result : undefined;
  const blocked = current?.denied || overviewError?.denied;
  const page = blocked ? undefined : current?.page;
  const error = current?.error ?? (blocked ? overviewError?.message : undefined);
  const topics = blocked ? [] : overview?.topics ?? [];
  const offset = query.offset ?? 0;
  const nextOffset = page?.nextOffset ?? null;
  return (
    <>
      {overview && !blocked && <ResearchOverview personId={personId} overview={overview} />}
      {overviewError && !overviewError.denied && <Alert tone="error" title={overviewError.message}
        action={<Button size="sm" onClick={() => setOverviewRevision((value) => value + 1)}>重试概览</Button>} />}
      <section aria-label="科研档案" className="lt-stack lt-research-history">
        <div className="lt-research-history-heading">
            <Title level={2} divider={false}>科研档案</Title>
            <Form className="lt-row lt-research-history-filters" onSubmit={(event) => {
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
              <Button type="submit" variant="outline">筛选</Button>
              {(from || to || topicId || kind || query.from || query.to || query.topicId || query.kind) && (
                <Button type="button" variant="ghost" onClick={() => {
                  setFrom("");
                  setTo("");
                  setTopicId(null);
                  setKind(null);
                  apply({});
                }}>重置</Button>
              )}
            </Form>
        </div>
        <Card>
          <div className="lt-stack" aria-busy={!page && !error}>
            {error ? <Alert tone="error" title={error}
              action={<Button size="sm" onClick={() => apply({ ...query })}>重试</Button>} /> : !page ? <Spinner label="加载科研档案" /> : (
              <>
                {page.entries.length === 0 ? <Empty title="此期间暂无科研记录" /> : (
                  <Timeline timeWidth="6em" items={page.entries.map((entry, index) => {
                    const { href, label } = source(entry, personId);
                    return {
                      key: `${entry.kind}-${entry.id}`,
                      time: entry.date !== page.entries[index - 1]?.date
                        && <time dateTime={entry.date}>{entry.date}</time>,
                      tone: "info",
                      icon: <Icon icon={entryIcons[entry.kind]} />,
                      title: <div className="lt-research-history-entry">
                        <Text muted>{label ?? entry.title}</Text>
                        <Link href={href}>{entry.kind === "journal" ? "查看当天日志" : entry.title}</Link>
                      </div>,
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
