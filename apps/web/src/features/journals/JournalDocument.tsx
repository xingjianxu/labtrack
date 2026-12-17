import { useEffect, useId, useRef, useState } from "react";
import { Alert, Button, ButtonGroup, Dialog, Input, Spinner, Tag } from "@bixlab/mtone";
import type { BlockEditorInput } from "@bixlab/mtone-blockeditor";
import { ChevronLeft, ChevronRight, Clock3, History, LockKeyhole, MessageSquareText } from "lucide-react";
import { api } from "../../lib/api";
import { navigate } from "../../lib/navigation";
import { JournalExcerpt } from "../guidance/TaskDiscussion";
import { StudentProfileCard } from "../people/StudentDirectory";
import { JournalComments } from "./JournalComments";
import { JournalEntry } from "./JournalEntry";
import { JournalHistory } from "./JournalHistory";
import { JournalTaskLinks } from "./JournalTaskLinks";
import {
  activeJournalRequest, formatJournalDate, journalDateTime, journalTasksResource, journalTime, journalWriteParams, shiftJournalDate,
  useJournalDetail, type JournalDetail, type JournalRequest, type JournalTarget,
} from "./queries";
import { useJournalEditing } from "./useJournalEditing";

type DocumentProps = {
  target: JournalTarget;
  studentName?: string;
  advisor: boolean;
  actorId: string;
  reload: number;
  onDate: (date: string) => void;
  onChanged: () => void;
};

export function JournalDocument(props: DocumentProps) {
  const [retry, setRetry] = useState(0);
  const { data, error } = useJournalDetail(props.target, retry);
  if (!data) {
    return (
      <div className="journal-paper journal-sheet-loading">
        {error ? <Alert tone="error" title={error} action={
          <Button size="sm" onClick={() => setRetry(retry + 1)}>重试</Button>
        } /> : <Spinner label="加载日志详情" />}
      </div>
    );
  }
  return <LoadedJournalDocument {...props} initial={data} />;
}

function PendingRequest({ request, advisor, busy, decide }: {
  request: JournalRequest;
  advisor: boolean;
  busy: boolean;
  decide: (id: string, approve: boolean) => void;
}) {
  return (
    <section className="journal-workflow journal-workflow--pending" aria-label="待审批的修改申请">
      <div className="lt-row lt-row--between">
        <Tag size="sm" tone="warning">待审批</Tag>
        <time dateTime={request.requestedAt}>{journalDateTime.format(new Date(request.requestedAt))}</time>
      </div>
      <p>{request.reason}</p>
      {advisor && <div className="lt-row">
        <Button size="sm" variant="outline" disabled={busy} onClick={() => decide(request.id, false)}>拒绝</Button>
        <Button size="sm" tone="accent" disabled={busy} onClick={() => decide(request.id, true)}>批准</Button>
      </div>}
    </section>
  );
}

function EditWindowRemaining({ deadline }: { deadline: string }) {
  const until = Date.parse(deadline);
  const [now, setNow] = useState(Date.now);
  const minutes = Math.max(0, Math.ceil((until - now) / 60_000));
  useEffect(() => {
    if (!minutes) return;
    const delay = Math.max(0, until - Date.now() - (minutes - 1) * 60_000);
    const timer = window.setTimeout(() => setNow(Date.now()), delay);
    return () => window.clearTimeout(timer);
  }, [minutes, until]);
  return <span>剩余 {Math.floor(minutes / 60)} 小时 {minutes % 60} 分钟</span>;
}

function LoadedJournalDocument({
  target, studentName, initial, advisor, actorId, reload, onDate, onChanged,
}: DocumentProps & { initial: JournalDetail }) {
  const { studentId, date } = target;
  const commentsId = useId();
  const entry = useRef<HTMLDivElement>(null);
  const selected = useRef("");
  const [excerpt, setExcerpt] = useState<{ body: string }>();
  const [panel, setPanel] = useState<"request" | "finish" | "history" | "discard" | "server">();
  const [reason, setReason] = useState("");
  const [finishRequestId, setFinishRequestId] = useState<string>();
  const [actionError, setActionError] = useState<string>();
  const editing = useJournalEditing(initial, onChanged, panel === "discard");
  const { detail, dirty, failure, actionBusy, saveBusy, readError, refresh } = editing;
  const lastReload = useRef(reload);
  useEffect(() => {
    if (reload === lastReload.current || actionBusy || saveBusy) return;
    lastReload.current = reload;
    void refresh();
  }, [actionBusy, refresh, reload, saveBusy]);
  const own = !advisor && actorId === studentId;
  const writable = own && Boolean(detail.editableUntil);
  const activeRequest = activeJournalRequest(detail);
  const finishOutdated = activeRequest?.id !== finishRequestId;
  const pending = detail.requests.find((request) => request.status === "pending");
  const lastVersion = detail.versions.at(-1);
  const saved = detail.updatedAt ? journalTime.format(new Date(detail.updatedAt)) : null;
  const documentKey = `${studentId}:${date}:${writable}:${editing.editorGeneration}`;

  function selectedJournalText() {
    const selection = window.getSelection();
    const range = selection?.rangeCount ? selection.getRangeAt(0) : undefined;
    return range && entry.current?.contains(range.commonAncestorContainer) ? selection?.toString() ?? "" : "";
  }

  function open(value: typeof panel) {
    setActionError(undefined);
    setPanel(value);
  }

  async function submitRequest() {
    if (!reason.trim()) return;
    const error = await editing.perform("无法提交修改申请", () => api.POST(
      "/api/journals/{studentId}/{date}/requests", {
        params: journalWriteParams(target),
        body: { reason: reason.trim() },
      },
    ));
    setActionError(error);
    if (!error) {
      setReason("");
      setPanel(undefined);
    }
  }

  async function decide(requestId: string, approve: boolean) {
    setActionError(await editing.perform("无法审批修改申请", () => api.POST(
      "/api/journals/{studentId}/{date}/decision", {
        params: journalWriteParams(target),
        body: { requestId, approve },
      },
    )));
  }

  async function finish() {
    if (!finishRequestId || finishOutdated) return;
    const error = await editing.perform("无法结束修改", (current) => api.POST(
      "/api/journals/{studentId}/{date}/finish", {
        params: journalWriteParams(target),
        body: { revision: current.revision },
      },
    ), { finishRequestId });
    setActionError(error);
    if (!error) setPanel(undefined);
  }

  const status = saveBusy ? "保存中…" : failure ? "保存失败"
    : dirty ? "待保存" : saved ? `已保存 ${saved}` : "自动保存";

  return (
    <article className="journal-paper journal-sheet" aria-labelledby={commentsId + "-document"}>
      <div className="journal-sheet-header">
        <div className="journal-sheet-date">
          <h2 id={commentsId + "-document"}>
            {advisor && studentName && <><StudentProfileCard personId={studentId} name={studentName} showAvatar={false} /> · </>}
            <time dateTime={date}>{formatJournalDate(date)}</time>
          </h2>
          {date === detail.today && <Tag size="sm" tone="blue">今天</Tag>}
          <ButtonGroup connected size="sm">
            <Button
              iconOnly variant="outline" aria-label="前一天" icon={<ChevronLeft size={16} aria-hidden="true" />}
              onClick={() => onDate(shiftJournalDate(date, -1))}
            />
            <Button
              iconOnly variant="outline" aria-label="后一天" icon={<ChevronRight size={16} aria-hidden="true" />}
              disabled={date >= detail.today} onClick={() => onDate(shiftJournalDate(date, 1))}
            />
          </ButtonGroup>
        </div>
        <div className="lt-row">
          {(writable || dirty) && <span className="journal-save-status" role="status">{status}</span>}
          {detail.state === "locked" && <span className="journal-lock">
            <LockKeyhole size={14} aria-hidden="true" /> 已锁定
          </span>}
          {(detail.state !== "open" || detail.versions.length > 0) && (
            <Button size="sm" variant="ghost" icon={<History size={15} aria-hidden="true" />}
              aria-label="修改记录" onClick={() => open("history")}>
              {lastVersion ? `V${lastVersion.number}` : "修改记录"}
            </Button>
          )}
          <Button size="sm" variant="ghost" icon={<MessageSquareText size={15} aria-hidden="true" />}
            aria-label="查看留言" onClick={() => document.getElementById(commentsId)?.scrollIntoView({ block: "start" })}>
            {detail.commentCount || "留言"}
          </Button>
          {(own || advisor) && <Button size="sm" variant="outline" onClick={() => {
            const query = new URLSearchParams({ journalDate: date, ...(advisor ? { studentId } : { compose: "1" }) });
            navigate(`/guidance?${query}`);
          }}>{advisor ? "查看私密指导" : "请求导师帮助"}</Button>}
          {own && detail.filled && <Button size="sm" variant="outline" disabled={Boolean(dirty) || saveBusy}
            onPointerDown={() => { selected.current = selectedJournalText(); }}
            onClick={() => {
              setExcerpt({ body: selected.current || selectedJournalText() });
              selected.current = "";
            }}>分享摘录</Button>}
          {own && detail.state === "locked" && <Button size="sm" variant="outline" onClick={() => open("request")}>
            申请修改
          </Button>}
        </div>
      </div>

      {pending && <PendingRequest request={pending} advisor={advisor} busy={actionBusy}
        decide={(id, approve) => { void decide(id, approve); }} />}
      {detail.state === "editing" && detail.editableUntil && (
        <div className="journal-workflow journal-workflow--editing lt-row lt-row--between">
          <span className="lt-row"><Clock3 size={16} aria-hidden="true" /> 修改中 ·
            <EditWindowRemaining key={detail.editableUntil} deadline={detail.editableUntil} />
            <time dateTime={detail.editableUntil}>截止 {journalDateTime.format(new Date(detail.editableUntil))}</time>
          </span>
          {own && activeRequest && <Button size="sm" variant="outline" onClick={() => {
            setFinishRequestId(activeRequest.id);
            open("finish");
          }}>结束修改</Button>}
        </div>
      )}
      {actionError && !panel && <Alert className="journal-sheet-feedback" tone="error" title={actionError} />}
      {readError && <Alert className="journal-sheet-feedback" tone="error" title={readError} action={
        <Button size="sm" disabled={actionBusy || saveBusy} onClick={() => void editing.refresh()}>刷新详情</Button>
      } />}
      {failure && dirty && (
        <Alert className="journal-sheet-feedback" tone="error" title="保存失败"
          description={failure.message} action={<div className="lt-row">
            {writable && <Button size="sm" disabled={actionBusy || saveBusy} onClick={() => void editing.save()}>重试</Button>}
            {(failure.conflict || !writable) && <Button
              size="sm" variant="ghost" disabled={actionBusy || saveBusy} onClick={() => {
                void editing.refresh();
                open("server");
              }}
            >查看服务器内容</Button>}
            <Button size="sm" variant="ghost" disabled={actionBusy || saveBusy}
              onClick={() => open("discard")}>放弃未保存内容</Button>
          </div>} />
      )}
      {dirty && !writable && <p className="journal-sheet-feedback journal-muted">未保存正文可复制。日志已锁定。</p>}
      <JournalTaskLinks target={target} revision={detail.revision} reload={reload} writable={writable} busy={actionBusy}
        save={(taskIds, basedOnRevision) => editing.perform("无法保存关联任务", ({ revision }) => api.PUT(journalTasksResource, {
          params: journalWriteParams(target), body: { revision, taskIds },
        }), { basedOnRevision })} />
      <div ref={entry} inert={actionBusy} aria-busy={actionBusy}>
        <JournalEntry
          blocks={(dirty?.blocks ?? detail.blocks) as BlockEditorInput[]}
          filled={Boolean(dirty) || detail.filled} editable={writable}
          documentKey={documentKey} onChange={editing.changeBlocks}
        />
      </div>
      <JournalComments
        id={commentsId} comments={detail.comments} studentId={studentId} actorId={actorId}
        advisor={advisor} busy={actionBusy}
        submit={(text, replyTo) => editing.perform("无法发送留言", () => api.POST(
          "/api/journals/{studentId}/{date}/comments", {
            params: journalWriteParams(target), body: { text, replyTo },
          },
        ))}
      />

      {excerpt && <JournalExcerpt date={date} studentId={studentId} initialBody={excerpt.body}
        close={() => setExcerpt(undefined)} />}
      {panel === "history" && <JournalHistory detail={detail} onClose={() => setPanel(undefined)} />}
      {panel === "server" && (
        <Dialog open title="服务器正文" className="journal-dialog" onOpenChange={(value) => { if (!value) setPanel(undefined); }}>
          <JournalEntry blocks={detail.blocks as BlockEditorInput[]} filled={detail.filled} editable={false}
            documentKey={documentKey + ":server:" + detail.revision} />
        </Dialog>
      )}
      {panel === "request" && (
        <Dialog open title="申请修改" description="批准后 24 小时内可修改，也可以提前结束。"
          onOpenChange={(value) => { if (!value && !actionBusy) setPanel(undefined); }}
          footer={<>
            <Button variant="outline" disabled={actionBusy} onClick={() => setPanel(undefined)}>取消</Button>
            <Button tone="accent" disabled={!reason.trim()} loading={actionBusy} onClick={() => void submitRequest()}>
              提交申请
            </Button>
          </>}
        >
          {actionError && <Alert tone="error" title={actionError} />}
          <Input.TextArea
            autoFocus aria-label="申请理由" placeholder="请填写申请理由" value={reason} maxLength={1000}
            disabled={actionBusy} onChange={(event) => setReason(event.target.value)}
          />
        </Dialog>
      )}
      {panel === "finish" && (
        <Dialog open title="确定结束修改？" description="保存当前正文后，日志将重新锁定。如需再次修改，须重新申请。"
          onOpenChange={(value) => { if (!value && !actionBusy) setPanel(undefined); }}
          footer={<>
            <Button variant="outline" disabled={actionBusy} onClick={() => setPanel(undefined)}>继续编辑</Button>
            <Button tone="accent" disabled={finishOutdated} loading={actionBusy}
              onClick={() => void finish()}>确认结束修改</Button>
          </>}
        >
          {finishOutdated ? <Alert tone="warning" title="修改窗口已变化，请关闭后重新确认。" />
            : actionError && <Alert tone="error" title={actionError} description={failure?.message} />}
        </Dialog>
      )}
      {panel === "discard" && (
        <Dialog open title={dirty ? "放弃未保存内容？" : "正文已保存"}
          description={dirty ? "当前页面将改为显示服务器上的正文。" : undefined}
          onOpenChange={(value) => { if (!value && !actionBusy) setPanel(undefined); }}
          footer={<>
            <Button variant="outline" disabled={actionBusy} onClick={() => setPanel(undefined)}>
              {dirty ? "取消" : "关闭"}
            </Button>
            {dirty && <Button tone="danger" disabled={saveBusy || actionBusy} onClick={() => {
              if (editing.discard()) setPanel(undefined);
            }}>确认放弃</Button>}
          </>}
        />
      )}
    </article>
  );
}
