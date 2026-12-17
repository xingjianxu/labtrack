import { useCallback, useEffect, useState } from "react";
import { Alert, Button, Card, DataList, Link, Empty, PageLayout, Spinner, Tag, Text } from "@bixlab/mtone";
import type { components, operations } from "@labtrack/api-client";
import { api, errorMessage, originHeader } from "../../lib/api";
import { useSession } from "../auth/session";
import { navigate, useRoute } from "../../lib/navigation";
import { journalDateTime, journalHref } from "../journals/queries";
import { StudentProfileCard } from "../people/StudentDirectory";
import { reportHref } from "../reports/queries";
import { reportListHref } from "../reports/ReportsPage";

type Inbox = components["schemas"]["NotificationInbox"];
type Notice = components["schemas"]["NotificationView"];
type Source = NonNullable<Notice["source"]>;

const sourceLabels: Record<Source["kind"], string> = {
  task: "查看任务",
  thesis_request: "查看学位论文",
  thesis_record: "查看学位论文",
  journal: "查看实验日志",
  guidance: "查看指导",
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
    case "guidance": return `/guidance?id=${source.id}`;
    case "weekly_report":
    case "weekly_report_reminder": return reportHref(source.personId, source.date);
    case "weekly_report_missing": return reportListHref(source.date, "missing");
    case "research_alert": return `/research?alertId=${source.id}`;
  }
}


export function NotificationsPage() {
  const { session } = useSession();
  const [inbox, setInbox] = useState<Inbox>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState<string>();
  const [sourceAttempt, setSourceAttempt] = useState(0);
  const { search } = useRoute();
  const sourceNotice = new URLSearchParams(search).get("source");
  const accountId = session?.effective.accountId;

  const load = useCallback(async (signal?: AbortSignal) => {
    try {
      const result = await api.GET("/api/notifications", { signal });
      if (result.data) setInbox(result.data);
      else setError(errorMessage(result.error, "无法读取通知"));
    } catch {
      if (!signal?.aborted) setError("无法读取通知");
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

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
    if (busy) return;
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
      await load();
    } catch {
      setError("无法更新通知");
    } finally {
      setBusy(undefined);
    }
  }

  return (
    <PageLayout title="个人通知" bordered={false} actions={inbox && (
      <div className="lt-row">
        <Tag tone={inbox.unreadCount ? "info" : "neutral"}>{inbox.unreadCount} 条未读</Tag>
        <Button variant="outline" loading={busy === "all"} disabled={Boolean(busy) || !inbox.unreadCount}
          onClick={() => void markRead()}>
          全部标为已读
        </Button>
      </div>
    )}>
      {(session?.effective.kind === "advisor" || session?.effective.roles.includes("admin")) && <ApprovalTodos />}
      {error && <Alert tone="error" title={error} />}
      {!inbox ? !error && <Spinner label="加载通知" /> : inbox.items.length === 0 ? <Empty title="暂无通知" /> : (
        <DataList
          aria-label="通知"
          items={inbox.items}
          getKey={(notice) => notice.id}
          getLabel={(notice) => notice.message}
          renderItem={(notice) => (
            <DataList.Item
              title={<Text strong={!notice.readAt}>{notice.message}</Text>}
              description={notice.source?.kind === "journal"
                ? journalDateTime.format(new Date(notice.createdAt))
                : new Date(notice.createdAt).toLocaleString("zh-CN")}
            />
          )}
          renderActions={(notice) => {
            const source = notice.source;
            if (!source && notice.readAt) return null;
            return (
              <div className="lt-row">
                {source && <Button variant="ghost" size="sm" onClick={() => {
                  setError("");
                  if (sourceNotice === notice.id) setSourceAttempt((attempt) => attempt + 1);
                  else navigate(`/notifications?source=${notice.id}`);
                }}>{sourceLabels[source.kind]}</Button>}
                {!notice.readAt && (
                  <Button variant="outline" size="sm" loading={busy === notice.id} disabled={Boolean(busy)}
                    onClick={() => void markRead(notice)}>
                    标为已读
                  </Button>
                )}
              </div>
            );
          }}
        />
      )}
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
  const handoffs = items.filter((item) => item.kind === "departed_assignee_task");
  const theses = items.filter((item) => item.kind === "thesis_request");
  const deadlines = items.filter((item) => item.kind === "task_deadline_request");
  const journals = items.filter((item) => item.kind === "journal_request");
  return <>
    {journals.length > 0 && (
      <Card title="待审日志修改">
        <DataList
          items={journals}
          getKey={(item) => item.id}
          getLabel={(item) => `${item.studentName} ${item.date}`}
          renderItem={(item) => (
            <DataList.Item
              title={<Link href={journalHref(item.personId, item.date)}>{item.date} 实验日志</Link>}
              description={
                <>
                  <StudentProfileCard personId={item.personId} name={item.studentName} />
                  {` · ${journalDateTime.format(new Date(item.createdAt))}`}
                </>
              }
            />
          )}
        />
      </Card>
    )}
    {handoffs.length > 0 && (
      <Card title="离组成员的未结任务">
        <DataList
          items={handoffs}
          getKey={(item) => item.taskId}
          getLabel={(item) => item.title}
          renderItem={(item) => (
            <DataList.Item
              title={<Link href={`/tasks/${item.taskId}`}>{item.title}</Link>}
              description={<StudentProfileCard personId={item.student.id} name={item.student.name} />}
            />
          )}
        />
      </Card>
    )}
    {theses.length > 0 && (
      <Card title="待审题目">
        <DataList
          items={theses}
          getKey={(item) => item.requestId}
          getLabel={(item) => item.title}
          renderItem={(item) => (
            <DataList.Item
              title={<Link href={`/people/${item.student.id}`}>{item.title}</Link>}
              description={<StudentProfileCard personId={item.student.id} name={item.student.name} />}
            />
          )}
        />
      </Card>
    )}
    {deadlines.length > 0 && (
      <Card title="待审改期">
        <DataList
          items={deadlines}
          getKey={(item) => item.requestId}
          getLabel={(item) => item.title}
          renderItem={(item) => (
            <DataList.Item
              title={<Link href={`/tasks/${item.taskId}`}>{item.title}</Link>}
              description={
                <>
                  <StudentProfileCard personId={item.student.id} name={item.student.name} />
                  {` · ${item.currentDueDate ?? "未设置"} → ${item.requestedDueDate}`}
                </>
              }
            />
          )}
        />
      </Card>
    )}
  </>;
}
