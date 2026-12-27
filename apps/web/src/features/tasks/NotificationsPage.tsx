import { useContext, useEffect, useState } from "react";
import { Alert, Button, DataList, Empty, Icon, PageLayout, RadioGroup, Spinner, Tag, Text, Title } from "@bixlab/mtone";
import { ArrowUpRight, CalendarClock, CheckCheck, ClipboardList } from "lucide-react";
import { PageLink as Link } from "../../lib/page-link";
import { beijingTime } from "../../lib/business-time";
import { SetUnreadCount } from "../../lib/notification-count";
import "./notifications.css";
import type { components, operations } from "@labtrack/api-client";
import { api, errorMessage, originHeader } from "../../lib/api";
import { useSession } from "../auth/session";
import { navigate, useRoute } from "../../lib/navigation";
import { journalHref } from "../journals/queries";
import { StudentProfileCard } from "../people/StudentDirectory";
import { reportHref } from "../reports/queries";
import { reportListHref } from "../reports/ReportsPage";

type Notice = components["schemas"]["NotificationView"] & { read: boolean };
type Inbox = Omit<components["schemas"]["NotificationInbox"], "items"> & { items: Notice[] };
type Source = NonNullable<Notice["source"]>;

const sourceLabels: Record<Source["kind"], string> = {
  task: "查看任务",
  thesis_request: "查看学位论文",
  thesis_record: "查看学位论文",
  journal: "查看实验日志",
  weekly_report: "查看周报",
  weekly_report_reminder: "查看周报",
  weekly_report_missing: "查看缺报汇总",
  research_alert: "查看提醒",
};

function sourceHref(source: Source) {
  switch (source.kind) {
    case "task": return `/tasks/${source.id}`;
    case "thesis_request":
    case "thesis_record": return `/people/${source.personId}`;
    case "journal": return journalHref(source.personId, source.date);
    case "weekly_report":
    case "weekly_report_reminder": return reportHref(source.personId, source.date);
    case "weekly_report_missing": return reportListHref(source.date, "missing");
    case "research_alert": return `/research?alertId=${source.id}`;
  }
}


export function NotificationsPage() {
  const { session } = useSession();
  const [inbox, setInbox] = useState<Inbox>();
  const [page, setPage] = useState({ unreadOnly: false, cursors: [] as string[] });
  const [error, setError] = useState("");
  const [loadError, setLoadError] = useState("");
  const [busy, setBusy] = useState<string>();
  const [sourceAttempt, setSourceAttempt] = useState(0);
  const { search } = useRoute();
  const sourceNotice = new URLSearchParams(search).get("source");
  const accountId = session?.effective.accountId;
  const setUnread = useContext(SetUnreadCount);
  const { unreadOnly, cursors } = page;

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    setLoadError("");
    setInbox(undefined);
    void api.GET("/api/notifications", {
      params: { query: { limit: 20, unreadOnly, cursor: cursors.at(-1) } }, signal,
    }).then(({ data, error }) => {
      if (signal.aborted) return;
      if (!data) return setLoadError(errorMessage(error, "无法读取通知"));
      setInbox({ ...data, items: data.items.map((item) => ({ ...item, read: Boolean(item.readAt) })) });
      setUnread(data.unreadCount);
    }).catch(() => { if (!signal.aborted) setLoadError("无法读取通知"); });
    return () => controller.abort();
  }, [page, accountId, setUnread]);

  useEffect(() => {
    if (!sourceNotice) return;
    const controller = new AbortController();
    void api.GET("/api/notifications/{notificationId}/source", {
      params: { path: { notificationId: sourceNotice } }, signal: controller.signal,
    }).then(({ data, error }) => {
      if (controller.signal.aborted) return;
      if (data) navigate(sourceHref(data), { replace: true });
      else setError(errorMessage(error, "无法打开通知来源"));
    }).catch(() => {
      if (!controller.signal.aborted) setError("无法打开通知来源");
    });
    return () => controller.abort();
  }, [sourceNotice, accountId, sourceAttempt]);

  async function markRead(notice?: Notice) {
    if (busy || !inbox) return;
    setBusy(notice?.id ?? "all");
    setError("");
    const header = originHeader();
    try {
      const result = notice
        ? await api.PUT("/api/notifications/{notificationId}/read", {
            params: { header, path: { notificationId: notice.id } },
          })
        : await api.PUT("/api/notifications/read-all", { params: { header } });
      if (!result.data) {
        setError(errorMessage(result.error, "无法更新通知"));
        return;
      }
      const count = result.data.unreadCount;
      setUnread(count);
      const items = inbox.items.flatMap((item) => {
        if (item.read || (notice && item.id !== notice.id)) return [item];
        return unreadOnly ? [] : [{ ...item, read: true }];
      });
      if (unreadOnly && !items.length && count > 0) {
        setPage({ unreadOnly, cursors: [] });
      } else {
        setInbox({ items, unreadCount: count, nextCursor: unreadOnly && !count ? null : inbox.nextCursor });
      }
    } catch {
      setError("无法更新通知");
    } finally {
      setBusy(undefined);
    }
  }

  const next = inbox?.nextCursor;
  const changePage = (nextPage: typeof page) => {
    setError("");
    setPage(nextPage);
  };
  return (
    <PageLayout title="个人通知" bordered={false} actions={inbox && (
      <div className="lt-row">
        <Tag tone={inbox.unreadCount ? "info" : "neutral"}>{inbox.unreadCount} 条未读</Tag>
        <Button variant="outline" loading={busy === "all"} disabled={Boolean(busy) || !inbox.unreadCount}
          leftSection={<Icon icon={CheckCheck} />} onClick={() => void markRead()}>
          全部标为已读
        </Button>
      </div>
    )}>
      {(session?.effective.kind === "advisor" || session?.effective.roles.includes("admin")) && <ApprovalTodos />}
      <div className="lt-row lt-row--between lt-notices-heading">
        <Title level={4}>消息记录</Title>
        <RadioGroup label="筛选通知" variant="segmented" size="sm" disabled={Boolean(busy)}
          options={[{ value: "all", label: "全部" }, { value: "unread", label: "未读" }]}
          value={unreadOnly ? "unread" : "all"}
          onValueChange={(value) => changePage({ unreadOnly: value === "unread", cursors: [] })} />
      </div>
      {error && <Alert tone="error" title={error} />}
      {loadError ? <Alert tone="error" title={loadError} action={
        <Button size="sm" onClick={() => changePage({ ...page })}>重试</Button>
      } /> : !inbox ? <Spinner label="加载通知" /> : <DataList
        aria-label="通知" items={inbox.items}
        empty={<Empty title={unreadOnly ? "暂无未读通知" : "暂无通知"} />}
        getKey={(notice) => notice.id}
        getLabel={(notice) => (notice.read ? "" : "未读，") + notice.message}
        renderItem={(notice) => (
          <div className="lt-notice" data-unread={!notice.read}>
            <Text strong={!notice.read}>{notice.message}</Text>
            <time dateTime={notice.createdAt} title={beijingTime(notice.createdAt, true) + " 北京时间"}>
              {beijingTime(notice.createdAt)}
            </time>
            <div className="lt-row">
              {notice.source && <Button variant="ghost" tone="accent" size="sm" onClick={() => {
                setError("");
                if (sourceNotice === notice.id) setSourceAttempt((attempt) => attempt + 1);
                else navigate(`/notifications?source=${notice.id}`);
              }}>{sourceLabels[notice.source.kind]}</Button>}
              {!notice.read && <Button variant="ghost" size="sm" loading={busy === notice.id}
                disabled={Boolean(busy)} onClick={() => void markRead(notice)}>标为已读</Button>}
            </div>
          </div>
        )}
      />}
      {(cursors.length > 0 || next) && <div className="lt-notices-pages">
        <Button size="sm" variant="outline" disabled={!cursors.length || Boolean(busy)}
          onClick={() => changePage({ unreadOnly, cursors: cursors.slice(0, -1) })}>上一页</Button>
        <Text muted>第 {cursors.length + 1} 页</Text>
        <Button size="sm" variant="outline" disabled={!next || Boolean(busy)}
          onClick={() => next && changePage({ unreadOnly, cursors: [...cursors, next] })}>下一页</Button>
      </div>}
    </PageLayout>
  );
}

function ApprovalTodos() {
  const [items, setItems] = useState<operations["listTodos"]["responses"][200]["content"]["application/json"]>([]);
  const [error, setError] = useState("");
  useEffect(() => {
    const controller = new AbortController();
    void api.GET("/api/todos", { signal: controller.signal }).then((response) => {
      if (controller.signal.aborted) return;
      if (response.data) setItems(response.data);
      else setError(errorMessage(response.error, "无法加载待办"));
    }).catch(() => { if (!controller.signal.aborted) setError("无法加载待办"); });
    return () => controller.abort();
  }, []);
  if (error) return <Alert tone="error" title={error} />;
  if (!items.length) return null;
  return <section aria-label="审批和交接" className="lt-stack lt-stack--sm">
    {items.map((item) => {
      const journal = item.kind === "journal_request";
      const deadline = item.kind === "task_deadline_request";
      const thesis = item.kind === "thesis_request";
      const id = journal ? item.id : deadline || thesis ? item.requestId : item.taskId;
      const person = journal ? { id: item.personId, name: item.studentName } : item.student;
      const label = journal ? "待审日志修改" : deadline ? "待审改期" : thesis ? "待审题目" : "离组成员的未结任务";
      const href = journal ? journalHref(item.personId, item.date) :
        thesis ? `/people/${person.id}` : `/tasks/${item.taskId}`;
      return <article className="lt-approval" key={`${item.kind}-${id}`}>
        <Icon icon={deadline ? CalendarClock : ClipboardList} tone="accent" />
        <div>
          <Text strong>{label}</Text>
          <StudentProfileCard personId={person.id} name={person.name} />
        </div>
        <div className="lt-approval-detail">
          <Link href={href}>{journal ? `${item.date} 实验日志` : item.title}</Link>
          {journal && <Text muted>{beijingTime(item.createdAt)}</Text>}
          {deadline && <Text muted>{item.currentDueDate ?? "未设置"} → {item.requestedDueDate}</Text>}
        </div>
        <Button tone="accent" variant="solid" size="sm" onClick={() => navigate(href)} leftSection={<Icon icon={ArrowUpRight} />}>
          {item.kind === "departed_assignee_task" ? "查看任务" : "查看申请"}
        </Button>
      </article>;
    })}
  </section>;
}
