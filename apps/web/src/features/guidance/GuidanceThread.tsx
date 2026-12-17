import { useEffect, useRef, useState } from "react";
import { Alert, Button, Card, Collapse, DatePicker, Dialog, Empty, Form, Input, Link, PageLayout, Select, Spinner, Tag } from "@bixlab/mtone";
import type { components } from "@labtrack/api-client";
import { api, errorMessage, originHeader } from "../../lib/api";
import { navigate } from "../../lib/navigation";
import { useSession } from "../auth/session";
import { journalHref } from "../journals/queries";
import { getPerson, listStudentCandidates } from "../people/queries";
import { StudentProfileCard } from "../people/StudentDirectory";
import { AuthorName, ExcerptDialog } from "./TaskDiscussion";

type Guidance = components["schemas"]["Guidance"];
type CreateInput = components["schemas"]["GuidanceCreate"];
type Update = components["schemas"]["GuidanceUpdate"];
type Sources = { studentId?: string; taskId?: string; journalDate?: string };
type PageProps = Sources & { id?: string; compose?: boolean };
type Option = { value: string; label: string };

const stateLabels: Record<Guidance["state"], string> = {
  open: "待回复", following: "跟进中", resolved: "已解决",
};

const filters = [
  { value: "pending", label: "待处理" },
  { value: "resolved", label: "已解决" },
  { value: "all", label: "全部" },
];

export function GuidancePage(props: PageProps) {
  const { session } = useSession();
  return <GuidancePageContent key={JSON.stringify([session?.effective.accountId, props])}
    {...props} advisor={session?.effective.kind === "advisor"} actorId={session?.effective.personId} />;
}

function GuidancePageContent({ id, taskId, journalDate, studentId, compose, advisor, actorId }: PageProps & {
  advisor: boolean;
  actorId?: string;
}) {
  const [threads, setThreads] = useState<Guidance[]>();
  const [error, setError] = useState("");
  const [filter, setFilter] = useState(id || taskId || journalDate ? "all" : "pending");
  const [reload, setReload] = useState(0);
  const [refreshing, setRefreshing] = useState(false);
  const [creating, setCreating] = useState(false);
  const composeOnFirstRead = useRef(Boolean(compose && !id));

  useEffect(() => {
    const controller = new AbortController();
    const fail = (message: string) => {
      if (controller.signal.aborted) return;
      setThreads(undefined);
      setError(message);
    };
    setError("");
    void api.GET("/api/guidance", {
      params: { query: { id, studentId, taskId, journalDate } }, signal: controller.signal,
    }).then(({ data, error }) => {
      if (controller.signal.aborted) return;
      if (data) {
        setThreads(data);
        const personalRequest = !advisor && !studentId && !taskId && !journalDate;
        if (composeOnFirstRead.current && (personalRequest || data.length === 0)) setCreating(true);
        composeOnFirstRead.current = false;
      } else {
        fail(errorMessage(error, "无法读取私密指导"));
      }
    }).catch(() => fail("无法读取私密指导")).finally(() => {
      if (!controller.signal.aborted) setRefreshing(false);
    });
    return () => controller.abort();
  }, [advisor, id, studentId, taskId, journalDate, reload]);

  const shown = threads?.filter((thread) => filter === "all"
    || (filter === "resolved" ? thread.state === "resolved" : thread.state !== "resolved"));

  return <PageLayout title="私密指导" bordered={false}>
    <div className="lt-stack">
      <div className="lt-row">
        {id || taskId || journalDate || studentId ? <Link href="/guidance">全部指导</Link> : null}
        {!id && <Select label="指导状态" options={filters} value={filter} onValueChange={(value) => setFilter(value ?? "pending")} />}
        {!id && !error && <Button tone="accent" disabled={!threads} onClick={() => setCreating(true)}>
          {advisor ? "记录单独指导" : "请求导师帮助"}
        </Button>}
      </div>
      {error ? <Alert tone="error" title={error} action={
        <Button size="sm" onClick={() => setReload((value) => value + 1)}>重试</Button>
      } /> : !shown ? <Spinner label="加载私密指导" /> : shown.length
        ? shown.map((thread) => <GuidanceThread key={thread.id} id={thread.id} thread={thread} refreshing={refreshing}
          advisor={advisor} update={(updated) => {
            setThreads((items) => items?.map((item) => item.id === updated.id ? updated : item));
          }} refresh={() => {
            setRefreshing(true);
            setReload((value) => value + 1);
          }} />)
        : <Empty title={filter === "pending" ? "暂无待处理指导" : "暂无私密指导"} />}
    </div>
    {creating && !error && <CreateDialog advisor={advisor} actorId={actorId}
      source={{ studentId, taskId, journalDate }} close={() => setCreating(false)}
      created={(thread) => navigate(`/guidance?id=${thread.id}`)} />}
  </PageLayout>;
}

type ThreadProps = {
  id: string;
  thread: Guidance;
  advisor: boolean;
  refreshing: boolean;
  update: (updated: Guidance) => void;
  refresh: () => void;
};

export function GuidanceThread({ id, thread, advisor, refreshing, update, refresh }: ThreadProps) {
  const [reply, setReply] = useState("");
  const [action, setAction] = useState<{ state: "following" | "resolved"; version: number }>();
  const [decision, setDecision] = useState("");
  const [reviewOn, setReviewOn] = useState("");
  const [sharing, setSharing] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const active = thread.state !== "resolved";
  const shareTarget = !refreshing && thread.canShareExcerpt ? thread.taskId : null;

  async function change(body?: Update) {
    if (busy || refreshing) return;
    setError("");
    setBusy(true);
    try {
      const params = { path: { id }, header: originHeader() };
      const result = body
        ? await api.PATCH("/api/guidance/{id}", { params, body })
        : await api.POST("/api/guidance/{id}/replies", { params, body: { body: reply.trim(), version: thread.version } });
      if (!result.data) {
        const stale = result.response.status === 409;
        setError(stale ? "记录已更新，请核对当前安排后重新操作。" : errorMessage(result.error));
        if (stale || result.response.status === 404) {
          setAction(undefined);
          refresh();
        }
        return;
      }
      update(result.data);
      if (body) setAction(undefined);
      else setReply("");
    } catch {
      setError("无法保存私密指导");
    } finally {
      setBusy(false);
    }
  }

  function openAction(state: "following" | "resolved") {
    setError("");
    setReviewOn(thread.reviewOn ?? "");
    setDecision(state === "following" ? thread.decision ?? "" : "");
    setAction({ state, version: thread.version });
  }

  return <Card title={<Link href={`/guidance?id=${id}`}>{thread.question}</Link>}
    extra={<Tag tone={active ? "blue" : "success"}>{stateLabels[thread.state]}</Tag>}>
    <div className="lt-stack">
      <div className="lt-row">
        {advisor && <StudentProfileCard personId={thread.studentId} name={thread.studentName} />}
        {thread.journalDate && <Link href={journalHref(thread.studentId, thread.journalDate)}>
          实验日志 · {thread.journalDate}
        </Link>}
        {thread.taskId && <Link href={`/tasks/${thread.taskId}`}>打开任务</Link>}
      </div>
      {thread.attempts && <div><strong>已尝试的方法</strong><p style={{ whiteSpace: "pre-wrap" }}>{thread.attempts}</p></div>}
      {thread.need && <div><strong>期望的帮助</strong><p style={{ whiteSpace: "pre-wrap" }}>{thread.need}</p></div>}
      {thread.reviewOn && <div><strong>复查日期</strong> <time dateTime={thread.reviewOn}>{thread.reviewOn}</time></div>}
      {thread.decision && <div><strong>处理决定</strong><p style={{ whiteSpace: "pre-wrap" }}>{thread.decision}</p></div>}
      {thread.result && <div><strong>处理结果</strong><p style={{ whiteSpace: "pre-wrap" }}>{thread.result}</p></div>}
      <Collapse variant="borderless" items={[{
        value: "history",
        label: "处理记录",
        content: <div className="lt-stack">{thread.history.map((entry) => <article key={entry.version}>
          <div className="lt-row">
            <AuthorName author={entry.actor} />
            <time dateTime={entry.occurredAt}>{new Date(entry.occurredAt).toLocaleString("zh-CN")}</time>
            <Tag size="sm">{stateLabels[entry.state]}</Tag>
          </div>
          {entry.reviewOn && <div><strong>复查日期</strong> <time dateTime={entry.reviewOn}>{entry.reviewOn}</time></div>}
          {entry.decision && entry.state !== "resolved" && <div>
            <strong>处理决定</strong><p style={{ whiteSpace: "pre-wrap" }}>{entry.decision}</p>
          </div>}
          {entry.result && <div><strong>处理结果</strong><p style={{ whiteSpace: "pre-wrap" }}>{entry.result}</p></div>}
        </article>)}</div>,
      }]} />
      {thread.replies.map((message) => <article key={message.id}>
        <div className="lt-row">
          <AuthorName author={message.author} />
          <time dateTime={message.createdAt}>{new Date(message.createdAt).toLocaleString("zh-CN")}</time>
        </div>
        <p style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{message.body}</p>
      </article>)}
      {error && !action && <Alert tone="error" title={error} />}
      {active && <form className="lt-stack" onSubmit={(event) => {
        event.preventDefault();
        if (reply.trim()) void change();
      }}>
        <Input.TextArea aria-label="回复" placeholder="回复" maxLength={4000}
          value={reply} disabled={busy || refreshing} onChange={(event) => setReply(event.target.value)} />
        <div className="lt-row">
          <Button type="submit" tone="accent" loading={busy && !action} disabled={refreshing || !reply.trim()}>发送回复</Button>
          {advisor && <Button type="button" variant="outline" disabled={busy || refreshing}
            onClick={() => openAction("following")}>安排复查</Button>}
          <Button type="button" variant="outline" disabled={busy || refreshing}
            onClick={() => openAction("resolved")}>标记已解决</Button>
        </div>
      </form>}
      {shareTarget && <div><Button variant="outline" onClick={() => setSharing(true)}>分享摘录</Button></div>}
    </div>
    {action && <Dialog open title={action.state === "following" ? "安排复查" : "标记已解决"}
      onOpenChange={(open) => { if (!open && !busy) setAction(undefined); }}
      footer={<>
        <Button variant="outline" disabled={busy} onClick={() => setAction(undefined)}>取消</Button>
        <Button tone="accent" loading={busy} disabled={action.state === "following" ? !reviewOn : !decision.trim()}
          onClick={() => void change(action.state === "following" ? {
            version: action.version, state: "following", reviewOn, ...(decision.trim() && { decision: decision.trim() }),
          } : { version: action.version, state: "resolved", result: decision.trim() })}>
          {action.state === "following" ? "保存复查安排" : "确认解决"}
        </Button>
      </>}>
      <div className="lt-stack">
        {error && <Alert tone="error" title={error} />}
        {action.state === "following" && <DatePicker label="复查日期" value={reviewOn} disabled={busy}
          onValueChange={(value) => setReviewOn(value ?? "")} />}
        <Form.Item label={action.state === "resolved" ? "处理结果" : "处理决定"} required={action.state === "resolved"}>
          <Input.TextArea maxLength={4000} value={decision} disabled={busy}
            onChange={(event) => setDecision(event.target.value)} />
        </Form.Item>
      </div>
    </Dialog>}
    {sharing && shareTarget && <ExcerptDialog taskId={shareTarget}
      source={{ kind: "guidance", id, field: "question" }}
      fields={[
        { value: "question", label: "问题" },
        ...(thread.attempts ? [{ value: "attempts", label: "已尝试的方法" }] : []),
        ...(thread.need ? [{ value: "need", label: "期望的帮助" }] : []),
      ]}
      accessChanged={() => {
        setSharing(false);
        refresh();
      }}
      close={() => setSharing(false)} />}
  </Card>;
}

function CreateDialog({ advisor, actorId, source, close, created }: {
  advisor: boolean;
  actorId?: string;
  source: Sources;
  close: () => void;
  created: (thread: Guidance) => void;
}) {
  const [studentId, setStudentId] = useState(source.studentId ?? "");
  const [taskId, setTaskId] = useState(source.taskId ?? "");
  const [students, setStudents] = useState<Option[]>();
  const [tasks, setTasks] = useState<Option[]>();
  const [question, setQuestion] = useState("");
  const [attempts, setAttempts] = useState("");
  const [need, setNeed] = useState("");
  const [decision, setDecision] = useState("");
  const [reviewOn, setReviewOn] = useState("");
  const [loadingTasks, setLoadingTasks] = useState(!advisor && !source.taskId);
  const [loadError, setLoadError] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const recipient = students?.find((student) => student.value === studentId);

  useEffect(() => {
    const controller = new AbortController();
    const signal = controller.signal;
    const fail = (message: string) => { if (!signal.aborted) setLoadError(message); };
    if (advisor && source.studentId) {
      void getPerson(source.studentId, signal).then(({ data, error }) => {
        if (signal.aborted) return;
        if (data?.kind === "student" && data.inGroup) {
          setStudents([{ value: data.id, label: data.name }]);
        } else {
          fail(errorMessage(error, "无法读取在组学生"));
        }
      }).catch(() => fail("无法读取在组学生"));
    } else if (advisor) {
      void listStudentCandidates(signal).then(({ data, error }) => {
        if (signal.aborted) return;
        if (data) setStudents(data.map((student) => ({ value: student.id, label: student.name })));
        else fail(errorMessage(error, "无法读取可选择的学生"));
      }).catch(() => fail("无法读取可选择的学生"));
    }
    if (!advisor && !source.taskId) {
      const ownJournal = source.journalDate && actorId
        ? api.GET("/api/journals/{studentId}/{date}/tasks", {
          params: { path: { studentId: actorId, date: source.journalDate } }, signal,
        })
        : undefined;
      void Promise.all([api.GET("/api/tasks", { signal }), ownJournal]).then(([result, links]) => {
        if (signal.aborted) return;
        if (!result.data) {
          fail(errorMessage(result.error, "无法读取可关联的任务"));
          return;
        }
        const current = result.data.filter((task) => task.assignee.id === actorId);
        const linked = current.filter((task) => links?.data?.taskIds.includes(task.id));
        setTasks(current.map((task) => ({ value: task.id, label: task.title })));
        if (linked.length === 1) setTaskId(linked[0].id);
      }).catch(() => fail("无法读取可关联的任务")).finally(() => {
        if (!signal.aborted) setLoadingTasks(false);
      });
    }
    return () => controller.abort();
  }, [actorId, advisor, source.journalDate, source.studentId, source.taskId]);

  async function submit() {
    if (!question.trim() || (advisor && !recipient) || busy || loadingTasks) return;
    setError("");
    setBusy(true);
    const body: CreateInput = {
      question: question.trim(), attempts: attempts.trim(), need: need.trim(),
      ...(advisor && { studentId }),
      ...(taskId && { taskId }),
      ...(source.journalDate && { journalDate: source.journalDate }),
      ...(advisor && decision.trim() && { decision: decision.trim() }),
      ...(advisor && reviewOn && { reviewOn }),
    };
    try {
      const result = await api.POST("/api/guidance", { params: { header: originHeader() }, body });
      if (result.data) created(result.data);
      else setError(errorMessage(result.error, "无法保存私密指导"));
    } catch {
      setError("无法保存私密指导");
    } finally {
      setBusy(false);
    }
  }

  return <Dialog open title={advisor ? "记录单独指导" : "请求导师帮助"}
    onOpenChange={(open) => { if (!open && !busy) close(); }}
    footer={<>
      <Button variant="outline" disabled={busy} onClick={close}>取消</Button>
      <Button tone="accent" loading={busy} disabled={!question.trim() || (advisor && !recipient) || loadingTasks}
        onClick={() => void submit()}>{advisor ? "保存指导记录" : "发送求助"}</Button>
    </>}>
    <div className="lt-stack">
      {(error || loadError) && <Alert tone="error" title={error || loadError} />}
      {advisor && !source.studentId && <Select label="学生" value={studentId}
        options={students ?? []} searchable disabled={busy || !students} onValueChange={(value) => setStudentId(value ?? "")} />}
      {advisor && recipient && <div className="lt-row">
        <span>接收学生</span>
        <StudentProfileCard personId={recipient.value} name={recipient.label} />
      </div>}
      {!advisor && !source.taskId && <Select label="关联任务" value={taskId} clearable
        placeholder="选择关联任务" options={tasks ?? []} searchable disabled={busy || !tasks}
        onValueChange={(value) => setTaskId(value ?? "")} />}
      {source.journalDate && <div>实验日志 · {source.journalDate}</div>}
      <Form.Item label="问题" required>
        <Input.TextArea autoFocus maxLength={4000} value={question} disabled={busy}
          onChange={(event) => setQuestion(event.target.value)} />
      </Form.Item>
      <Form.Item label="已尝试的方法">
        <Input.TextArea maxLength={4000} value={attempts} disabled={busy}
          onChange={(event) => setAttempts(event.target.value)} />
      </Form.Item>
      <Form.Item label="期望的帮助">
        <Input.TextArea maxLength={4000} value={need} disabled={busy}
          onChange={(event) => setNeed(event.target.value)} />
      </Form.Item>
      {advisor && <>
        <Form.Item label="处理决定">
          <Input.TextArea maxLength={4000} value={decision} disabled={busy}
            onChange={(event) => setDecision(event.target.value)} />
        </Form.Item>
        <DatePicker label="复查日期" value={reviewOn} clearable disabled={busy}
          onValueChange={(value) => setReviewOn(value ?? "")} />
      </>}
    </div>
  </Dialog>;
}
