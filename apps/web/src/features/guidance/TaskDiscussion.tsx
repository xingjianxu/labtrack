import { useEffect, useState } from "react";
import { Alert, Button, Card, Dialog, Empty, Input, Link, Select, Spinner, useToast } from "@bixlab/mtone";
import type { components } from "@labtrack/api-client";
import { api, errorMessage, originHeader } from "../../lib/api";
import { navigate } from "../../lib/navigation";
import { useSession } from "../auth/session";
import { StudentProfileCard } from "../people/StudentDirectory";

type Discussion = components["schemas"]["TaskDiscussion"];
type DiscussionInput = components["schemas"]["TaskDiscussionInput"];
type Preview = components["schemas"]["TaskDiscussionPreview"];
type Source = Extract<DiscussionInput, { kind: "excerpt_preview" }>["source"];
type Option = { value: string; label: string };

function send(taskId: string, body: DiscussionInput) {
  return api.POST("/api/tasks/{taskId}/discussion", {
    params: { path: { taskId }, header: originHeader() }, body,
  });
}

export function AuthorName({ author }: { author: Discussion["items"][number]["author"] }) {
  return author.kind === "student"
    ? <StudentProfileCard personId={author.id} name={author.name} showAvatar={false} />
    : <span>{author.name}</span>;
}

export function TaskDiscussion({ taskId, taskVersion }: { taskId: string; taskVersion: number }) {
  const { session } = useSession();
  return <DiscussionView key={`${session?.effective.accountId}:${taskId}`}
    taskId={taskId} taskVersion={taskVersion} kind={session?.effective.kind} />;
}

function DiscussionView({ taskId, taskVersion, kind }: {
  taskId: string;
  taskVersion: number;
  kind?: "advisor" | "staff" | "student";
}) {
  const [loaded, setLoaded] = useState<{ taskVersion: number; discussion: Discussion }>();
  const [error, setError] = useState("");
  const [loadError, setLoadError] = useState("");
  const [body, setBody] = useState("");
  const [saving, setSaving] = useState(false);
  const [reload, setReload] = useState(0);
  const [sharing, setSharing] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    const fail = (message: string) => {
      if (controller.signal.aborted) return;
      setLoaded(undefined);
      setLoadError(message);
    };
    setLoadError("");
    void api.GET("/api/tasks/{taskId}/discussion", {
      params: { path: { taskId } }, signal: controller.signal,
    }).then(({ data, error }) => {
      if (controller.signal.aborted) return;
      if (data) setLoaded({ taskVersion, discussion: data });
      else fail(errorMessage(error, "无法读取任务讨论"));
    }).catch(() => fail("无法读取任务讨论"));
    return () => controller.abort();
  }, [taskId, taskVersion, reload]);
  const discussion = loaded?.discussion;
  const canPost = loaded?.taskVersion === taskVersion && discussion?.canPost === true;

  async function comment() {
    if (!canPost || !body.trim() || saving) return;
    setSaving(true);
    setError("");
    try {
      const result = await send(taskId, { kind: "comment", body: body.trim() });
      if (!result.data || !("id" in result.data)) {
        setError(errorMessage(result.error, "无法发布发言"));
      } else {
        setBody("");
      }
      setReload((value) => value + 1);
    } catch {
      setError("无法发布发言");
    } finally {
      setSaving(false);
    }
  }

  const studentWriter = kind === "student" && canPost;
  const guidanceQuery = new URLSearchParams({ taskId });
  if (studentWriter) guidanceQuery.set("compose", "1");

  return <Card title="任务讨论" extra={<div className="lt-row">
    {(kind === "advisor" || studentWriter) && (
      <Button size="sm" variant="outline" onClick={() => navigate(`/guidance?${guidanceQuery}`)}>
        {studentWriter ? "请求导师帮助" : "查看私密指导"}
      </Button>
    )}
    {studentWriter && <Button size="sm" variant="outline" onClick={() => setSharing(true)}>分享摘录</Button>}
  </div>}>
    {loadError ? <Alert tone="error" title={loadError} action={
      <Button size="sm" onClick={() => setReload((value) => value + 1)}>重试</Button>
    } /> : !discussion ? <Spinner label="加载任务讨论" /> : <>
      {discussion.items.length ? <div className="lt-stack">
        {discussion.items.map((item) => <article key={item.id}>
          <div className="lt-row">
            <AuthorName author={item.author} />
            <time dateTime={item.createdAt}>{new Date(item.createdAt).toLocaleString("zh-CN")}</time>
          </div>
          <p style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{item.body}</p>
        </article>)}
      </div> : <Empty title="暂无讨论" />}
      {canPost && <form className="lt-stack" onSubmit={(event) => {
        event.preventDefault();
        void comment();
      }}>
        <Input.TextArea aria-label="讨论内容" placeholder="讨论内容" maxLength={4000} value={body}
          disabled={saving} onChange={(event) => setBody(event.target.value)} />
        {error && <Alert tone="error" title={error} />}
        <div><Button type="submit" tone="accent" loading={saving} disabled={!body.trim()}>发布发言</Button></div>
      </form>}
    </>}
    {sharing && studentWriter && <ExcerptDialog taskId={taskId} close={() => setSharing(false)}
      accessChanged={() => {
        setSharing(false);
        setReload((value) => value + 1);
      }}
      published={() => {
        setSharing(false);
        setReload((value) => value + 1);
      }} />}
  </Card>;
}

type ExcerptProps = {
  taskId?: string;
  source?: Source;
  initialBody?: string;
  targets?: Option[];
  fields?: Option[];
  lookupError?: string;
  close: () => void;
  published?: () => void;
  accessChanged?: () => void;
};

export function ExcerptDialog({
  taskId, source, initialBody = "", targets, fields, lookupError, close, published, accessChanged,
}: ExcerptProps) {
  const [target, setTarget] = useState(taskId ?? "");
  const [date, setDate] = useState("");
  const [field, setField] = useState(fields?.[0]?.value ?? "");
  const [body, setBody] = useState(initialBody);
  const [preview, setPreview] = useState<Preview>();
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const toast = useToast();

  const selectedSource: Source | undefined = source?.kind === "guidance" && field
    ? { ...source, field: field as Extract<Source, { kind: "guidance" }>["field"] }
    : source ?? (date ? { kind: "journal", date } : undefined);

  async function submit() {
    if (!selectedSource || !target || !body.trim() || saving) return;
    setSaving(true);
    setError("");
    try {
      const result = await send(target, preview
        ? { kind: "excerpt_confirm", previewId: preview.previewId }
        : { kind: "excerpt_preview", source: selectedSource, body });
      if (!result.data && accessChanged && (result.error?.code === "TASK_MATERIALS_LOCKED"
        || result.response.status === 403 || result.response.status === 404)) {
        toast.error({ title: errorMessage(result.error, "请重新查看任务的当前权限") });
        accessChanged();
        return;
      }
      if (preview) {
        if (!result.data || !("id" in result.data)) {
          setPreview(undefined);
          setError(errorMessage(result.error, "无法确认发布摘录"));
        } else {
          toast.success({ title: "摘录已发布到任务讨论" });
          if (published) published();
          else close();
        }
      } else {
        if (result.data && "previewId" in result.data) setPreview(result.data);
        else setError(errorMessage(result.error, "无法预览所选摘录，请选择已保存的纯文本"));
      }
    } catch {
      setError("操作失败，请重试");
    } finally {
      setSaving(false);
    }
  }

  return <Dialog open title={preview ? "预览任务讨论摘录" : "分享摘录"}
    onOpenChange={(open) => { if (!open && !saving) close(); }}
    footer={<>
      <Button variant="outline" disabled={saving} onClick={preview ? () => setPreview(undefined) : close}>
        {preview ? "返回修改" : "取消"}
      </Button>
      <Button tone="accent" loading={saving} disabled={!target || !selectedSource || !body.trim()}
        onClick={() => void submit()}>{preview ? "确认发布" : "预览摘录"}</Button>
    </>}>
    <div className="lt-stack">
      {(error || lookupError) && <Alert tone="error" title={error || lookupError} />}
      {preview ? <>
        <p>以下文字将对有权读取该任务的成员可见。</p>
        <p aria-label="将发布的摘录" style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{preview.body}</p>
      </> : <>
        {!taskId && <Select label="发布到任务" placeholder="选择任务" value={target}
          options={targets ?? []} disabled={!targets?.length || saving} onValueChange={(value) => setTarget(value ?? "")}
          emptyContent="当前没有由你执行的任务" />}
        {!source && <>
          <Input type="date" aria-label="实验日志日期" value={date} onChange={(event) => setDate(event.target.value)}
            disabled={saving} />
          {date && <Link href={`/journals?date=${encodeURIComponent(date)}`} target="_blank" rel="noreferrer">查看该日实验日志</Link>}
        </>}
        {fields && <Select label="指导摘录来源" value={field} options={fields}
          disabled={saving} onValueChange={(value) => setField(value ?? "")} />}
        <Input.TextArea aria-label="摘录文字" placeholder="粘贴明确选取的原文片段" maxLength={4000}
          value={body} disabled={saving} onChange={(event) => setBody(event.target.value)} />
      </>}
    </div>
  </Dialog>;
}

export function JournalExcerpt({ date, studentId, initialBody, close }: {
  date: string;
  studentId: string;
  initialBody: string;
  close: () => void;
}) {
  const [targets, setTargets] = useState<Option[]>();
  const [error, setError] = useState("");

  useEffect(() => {
    const controller = new AbortController();
    void api.GET("/api/tasks", { signal: controller.signal }).then(({ data, error }) => {
      if (controller.signal.aborted) return;
      if (data) setTargets(data.filter((task) => task.assignee.id === studentId && task.disposition.state === "active")
        .map((task) => ({ value: task.id, label: task.title })));
      else setError(errorMessage(error, "无法读取可发布的任务"));
    }).catch(() => { if (!controller.signal.aborted) setError("无法读取可发布的任务"); });
    return () => controller.abort();
  }, [studentId]);

  return <ExcerptDialog source={{ kind: "journal", date }} initialBody={initialBody} targets={targets}
    lookupError={error} close={close} accessChanged={close} />;
}
