import { useEffect, useRef, useState } from "react";
import { Alert, Button, Card, Checkbox, DatePicker, Dialog, Empty, Link, Spinner, Tag, Text, useToast } from "@bixlab/mtone";
import type { components } from "@labtrack/api-client";
import { api, errorMessage, originHeader, type SessionInfo } from "../../lib/api";
import { useRoute } from "../../lib/navigation";
import { reportHref } from "../reports/queries";
import { confirmationLabels, dispositionLabels, statusLabels } from "../tasks/TaskFields";
import { MeetingDecisionList } from "./MeetingActions";
import type { PresentationDetail } from "./queries";

type Recap = components["schemas"]["MeetingResearchRecap"];
type ExcerptInput = components["schemas"]["RecapExcerptInput"];
type Preview = components["schemas"]["RecapExcerptPreview"];
type Dates = Pick<Recap, "from" | "to">;

const resultLabels = { completed: "完成", partial: "部分完成", incomplete: "未完成", cancelled: "取消" };
const requestLabels = { open: "待回复", following: "跟进中", resolved: "已解决" };

export function canViewWorkRecap(session: SessionInfo | null, presentation: Pick<PresentationDetail, "kind" | "presenterId">) {
  const actor = session?.effective;
  return session?.access === "full" && presentation.kind === "work"
    && (actor?.kind === "advisor" || actor?.kind === "student" && actor.personId === presentation.presenterId);
}

function send(presentationId: string, body: ExcerptInput) {
  return api.POST("/api/presentations/{presentationId}/research-recap/excerpts", {
    params: { path: { presentationId }, header: originHeader() }, body,
  });
}

export function WorkRecap({ detail, author, blocked, onPublishing, onPublished, onConflict, decisionRevision }: {
  detail: PresentationDetail;
  author: boolean;
  blocked: boolean;
  onPublishing: (pending: boolean) => void;
  onPublished: (detail: PresentationDetail) => void;
  onConflict: () => Promise<void>;
  decisionRevision: number;
}) {
  const { hash } = useRoute();
  const toast = useToast();
  const [filter, setFilter] = useState<Partial<Dates>>({});
  const loadedScope = useRef<{ presentationId: string; filter: Partial<Dates> }>(undefined);
  const [recap, setRecap] = useState<Recap>();
  const [dates, setDates] = useState<Dates>({ from: "", to: "" });
  const [selection, setSelection] = useState<string[]>([]);
  const [preview, setPreview] = useState<Preview>();
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [shareError, setShareError] = useState("");
  const [busy, setBusy] = useState(false);
  const { id: presentationId, presenterId, version } = detail;

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    const scopeChanged = loadedScope.current?.presentationId !== presentationId || loadedScope.current?.filter !== filter;
    if (scopeChanged) {
      setLoading(true);
      setSelection([]);
      setPreview(undefined);
    }
    setLoadError("");
    const fail = (message: string) => {
      if (signal.aborted) return;
      setRecap(undefined);
      setLoadError(message);
      setLoading(false);
    };
    void api.GET("/api/presentations/{presentationId}/research-recap", {
      params: { path: { presentationId }, query: filter }, signal,
    }).then(({ data, error }) => {
      if (signal.aborted) return;
      if (!data) {
        fail(errorMessage(error, "无法读取会前回顾"));
        return;
      }
      loadedScope.current = { presentationId, filter };
      setRecap(data);
      if (scopeChanged) setDates({ from: data.from, to: data.to });
      setLoading(false);
    }).catch(() => fail("无法读取会前回顾"));
    return () => controller.abort();
  }, [presentationId, filter, decisionRevision]);

  useEffect(() => {
    if (hash === "#work-recap") document.getElementById("work-recap")?.scrollIntoView();
  }, [hash]);

  const datesApplied = recap?.from === dates.from && recap?.to === dates.to;

  async function reloadAfterConflict(message: string) {
    setShareError(message);
    setPreview(undefined);
    setSelection([]);
    setRecap(undefined);
    setLoading(true);
    setFilter((current) => ({ ...current }));
    await onConflict();
  }

  async function previewSelection() {
    if (!recap || !datesApplied || !selection.length || busy || blocked) return;
    setBusy(true);
    setShareError("");
    try {
      const { data, error, response } = await send(presentationId, {
        kind: "preview", version, from: recap.from, to: recap.to, progressIds: selection,
      });
      if (data && "previewId" in data) {
        setPreview(data);
      } else if (response.status === 409) {
        await reloadAfterConflict("内容已更新，请重新选择结论并预览。");
      } else {
        setShareError(errorMessage(error, "无法预览所选摘录"));
      }
    } catch {
      setShareError("无法预览所选摘录，请重试");
    } finally {
      setBusy(false);
    }
  }

  async function publishSelection() {
    if (!preview || busy || blocked) return;
    setBusy(true);
    onPublishing(true);
    setShareError("");
    try {
      const { data, error, response } = await send(presentationId, { kind: "confirm", previewId: preview.previewId });
      setPreview(undefined);
      if (data && "bodyBlocks" in data) {
        setSelection([]);
        onPublished(data);
        toast.success({ title: "公开摘录已加入汇报正文" });
      } else if (response.status === 409) {
        await reloadAfterConflict("摘录预览已失效，请重新选择结论并预览。");
      } else {
        setShareError(errorMessage(error, "无法发布所选摘录"));
      }
    } catch {
      setShareError("无法确认发布结果，请刷新汇报正文后重试");
      setPreview(undefined);
    } finally {
      onPublishing(false);
      setBusy(false);
    }
  }

  return <section id="work-recap" aria-label="会前回顾">
    <Card title="会前回顾">
      <div className="lt-stack">
        <div className="lt-row">
          <DatePicker label="开始日期" value={dates.from} disabled={loading || busy}
            onValueChange={(from) => setDates({ ...dates, from })} />
          <DatePicker label="结束日期" value={dates.to} disabled={loading || busy}
            onValueChange={(to) => setDates({ ...dates, to })} />
          <Button variant="outline" disabled={loading || busy || !dates.from || !dates.to}
            onClick={() => { setShareError(""); setFilter({ ...dates }); }}>应用</Button>
        </div>
        {loadError && <Alert tone="error" title={loadError} action={
          <Button size="sm" onClick={() => setFilter({})}>重新加载默认期间</Button>
        } />}
        {loading && <Spinner label="加载会前回顾" />}
        {shareError && <Alert tone="error" title={shareError} />}
        {!loading && recap && <>
          {recap.previousWorkId && <div className="lt-stack">
            <Link href={`/presentations/${recap.previousWorkId}`}>上次有效工作汇报</Link>
            {recap.previousDecisions.length > 0 && <section aria-label="上次决定" className="lt-stack">
              <Text strong>上次决定</Text>
              <MeetingDecisionList decisions={recap.previousDecisions} />
            </section>}
          </div>}
          <div className="lt-stack">
            <Text strong>未结任务</Text>
            {recap.openTasks.length === 0 ? <Empty title="暂无未结任务" /> : recap.openTasks.map((item) => (
              <div className="lt-row" key={item.id}>
                <Link href={`/tasks/${item.id}`}>{item.title}</Link>
                <Tag size="sm">{statusLabels[item.status]}</Tag>
                {item.confirmation === "pending" && <Tag size="sm">{confirmationLabels.pending}</Tag>}
                {item.disposition === "paused" && <Tag size="sm">{dispositionLabels.paused}</Tag>}
                {item.dueDate && <Text muted>截止 {item.dueDate}</Text>}
              </div>
            ))}
          </div>
          <div className="lt-stack">
            <Text strong>有效进展</Text>
            {recap.progress.length === 0 ? <Empty title="期间暂无有效进展" /> : recap.progress.map((item) => (
              <div className="lt-row" key={item.id}>
                {author ? <Checkbox label={item.conclusion} checked={selection.includes(item.id)}
                  disabled={busy || !selection.includes(item.id) && selection.length >= 20}
                  onCheckedChange={(checked) => setSelection(
                    (current) => checked ? [...current, item.id] : current.filter((id) => id !== item.id),
                  )} /> : <Text>{item.conclusion}</Text>}
                <Link href={reportHref(presenterId, item.reportWeekStart)}>查看周报</Link>
              </div>
            ))}
            {author && recap.progress.length > 0 && <div className="lt-row">
              <Button variant="outline" loading={busy && !preview} disabled={!datesApplied || !selection.length || blocked}
                onClick={() => void previewSelection()}>预览公开摘录</Button>
              {blocked && <Text muted>保存正文后可发布摘录</Text>}
            </div>}
          </div>
          <div className="lt-stack">
            <Text strong>周计划</Text>
            {recap.plans.length === 0 ? <Empty title="期间暂无周计划" /> : recap.plans.map((item) => (
              <div className="lt-row" key={item.id}>
                <Link href={`/planning?studentId=${presenterId}&weekStart=${item.weekStart}&itemId=${item.id}`}>
                  {item.goal}
                </Link>
                {item.result && <Tag size="sm">{resultLabels[item.result]}</Tag>}
                {item.deferred && <Tag size="sm">已暂缓</Tag>}
                <Text muted>{item.dueDate ? `计划于 ${item.dueDate}` : `${item.weekStart} 当周`}</Text>
              </div>
            ))}
          </div>
          <div className="lt-stack">
            <Text strong>未处理求助</Text>
            {recap.requests.length === 0 ? <Empty title="暂无未处理求助" /> : recap.requests.map((item) => (
              <div className="lt-row" key={item.id}>
                <Link href={`/guidance?id=${item.id}`}>{item.question}</Link>
                <Tag size="sm">{requestLabels[item.state]}</Tag>
                {item.reviewOn && <Text muted>复查 {item.reviewOn}</Text>}
              </div>
            ))}
          </div>
        </>}
      </div>
    </Card>
    {preview && <Dialog open title="预览公开摘录"
      onOpenChange={(open) => { if (!open && !busy) setPreview(undefined); }}
      footer={<>
        <Button variant="outline" disabled={busy} onClick={() => setPreview(undefined)}>取消</Button>
        <Button tone="accent" loading={busy} disabled={blocked} onClick={() => void publishSelection()}>确认发布</Button>
      </>}>
      <div className="lt-stack">
        <Text>以下文字将追加到组内成员可查看的汇报正文。</Text>
        <ul>
          {preview.excerpts.map((excerpt, index) => <li key={selection[index]}>{excerpt}</li>)}
        </ul>
      </div>
    </Dialog>}
  </section>;
}
