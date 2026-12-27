import { beijingTime } from "../../lib/business-time";
import { useEffect, useState } from "react";
import { Alert, Button, DatePicker, Form, Input, Select, Spinner, Tag, Text, useToast } from "@bixlab/mtone";
import { PageLink as Link } from "../../lib/page-link";
import type { operations } from "@labtrack/api-client";
import { api, errorMessage, originHeader } from "../../lib/api";
import { reportHref } from "../reports/queries";
import { TaskDialog } from "../tasks/TaskDialog";

type ResearchAlert = operations["listResearchAlerts"]["responses"][200]["content"]["application/json"][number];
type Week = ResearchAlert["evidence"][number];

const reasonLabels: Record<ResearchAlert["reason"], string> = {
  no_progress: "两周暂无关键进展",
  missing_report: "缺周报",
  verify_progress: "待核实进展",
};

function weekStatus(week: Week) {
  if (week.exempt) return "已豁免";
  if (!week.required) return "未计入应报周";
  return week.submitted ? "已提交" : "缺周报";
}

function Weeks({ studentId, weeks }: { studentId: string; weeks: Week[] }) {
  return (
    <ul className="lt-stack lt-stack--sm">
      {weeks.map((week) => (
        <li className="lt-stack lt-stack--sm" key={week.weekStart}>
          <div className="lt-row">
            {week.reportVersion !== null ? (
              <Link href={reportHref(studentId, week.weekStart, week.reportVersion)}>{week.weekStart}</Link>
            ) : <Text>{week.weekStart}</Text>}
            <Tag>{weekStatus(week)}</Tag>
          </div>
          {week.noProgressReason && <Text>{week.noProgressReason}</Text>}
          {week.difficulties && <Text>{week.difficulties}</Text>}
          {week.progress.length > 0 && (
            <ul className="lt-stack lt-stack--sm">
              {week.progress.map((item) => (
                <li key={item.id} className="lt-row">
                  <Text>{item.conclusion}</Text>
                  {week.weekStart !== item.reportWeekStart && (
                    <Link href={reportHref(studentId, item.reportWeekStart)}>首次填报周报</Link>
                  )}
                </li>
              ))}
            </ul>
          )}
        </li>
      ))}
    </ul>
  );
}

function AlertHeading({ alert }: { alert: ResearchAlert }) {
  return <div className="lt-row">
    {alert.topicId ? <Link href={`/topics/${alert.topicId}`}>主课题</Link> : <Tag>个人</Tag>}
    <Text strong>{reasonLabels[alert.reason]}</Text>
  </div>;
}

function OpenFollowUp({ alertId, open }: { alertId: string; open?: (id: string) => void }) {
  return open && <Button type="button" variant="ghost" size="sm" onClick={() => open(alertId)}>查看跟进</Button>;
}

function AlertHistory({ alert, onFollowUp }: { alert: ResearchAlert; onFollowUp?: (id: string) => void }) {
  return <article className="lt-stack lt-stack--sm">
    <AlertHeading alert={alert} />
    <OpenFollowUp alertId={alert.id} open={onFollowUp} />
    {alert.history.map((event, index) => (
      <div key={event.version} className="lt-stack lt-stack--sm">
        <div className="lt-row">
          <Tag>{event.state === "resolved" ? "已解除" : index === 0 ? "已触发" : "已重算"}</Tag>
          <Text muted>{beijingTime(event.occurredAt, true)}</Text>
        </div>
        <Weeks studentId={alert.studentId} weeks={event.evidence} />
      </div>
    ))}
  </article>;
}

function ExemptionDialog({ studentId, close, saved }: {
  studentId: string;
  close: () => void;
  saved: () => void;
}) {
  const [mainTopic, setMainTopic] = useState<string>();
  const [loadError, setLoadError] = useState<string>();
  const [scope, setScope] = useState("student");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [reason, setReason] = useState("");
  useEffect(() => {
    const controller = new AbortController();
    const fallback = "无法读取当前主课题";
    void api.GET("/api/topics", {
      params: { query: { ownerId: studentId } }, signal: controller.signal,
    }).then(({ data, error }) => {
      if (controller.signal.aborted) return;
      if (data) setMainTopic(data.find((topic) => topic.mainFor === studentId)?.id);
      else setLoadError(errorMessage(error, fallback));
    }).catch(() => { if (!controller.signal.aborted) setLoadError(fallback); });
    return () => controller.abort();
  }, [studentId]);

  async function save() {
    if (from > to) throw new Error("结束日期应在开始日期当天或之后");
    const { data, error } = await api.POST("/api/research/alerts/exemptions", {
      params: { header: originHeader() },
      body: { studentId, topicId: scope === "main" ? mainTopic : null, from, to, reason },
    });
    if (!data) throw new Error(errorMessage(error, "无法登记豁免"));
    saved();
  }

  return <TaskDialog title="登记豁免" submitLabel="保存" close={close} save={save}
    submitDisabled={!from || !to || !reason.trim() || (scope === "main" && !mainTopic)}>
    {(saving) => <>
      {loadError && <Alert tone="error" title={loadError} />}
      <Select label="适用范围" value={scope} disabled={saving} onValueChange={(value) => setScope(value ?? "student")}
        options={mainTopic ? [{ value: "student", label: "个人" }, { value: "main", label: "主课题" }]
          : [{ value: "student", label: "个人" }]} />
      <DatePicker label="开始日期" value={from} disabled={saving} onValueChange={(value) => setFrom(value ?? "")} />
      <DatePicker label="结束日期" value={to} disabled={saving} onValueChange={(value) => setTo(value ?? "")} />
      <Form.Item label="豁免原因" required>
        <Input.TextArea aria-label="豁免原因" required value={reason} maxLength={1000} disabled={saving}
          onChange={(event) => setReason(event.target.value)} />
      </Form.Item>
    </>}
  </TaskDialog>;
}

export function AlertEvidence({ studentId, onChange, onFollowUp }: {
  studentId: string; onChange?: () => void; onFollowUp?: (id: string) => void;
}) {
  const toast = useToast();
  const [result, setResult] = useState<{ studentId: string; alerts?: ResearchAlert[]; error?: string }>();
  const [expanded, setExpanded] = useState(false);
  const [exemptionOpen, setExemptionOpen] = useState(false);
  const [reload, setReload] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    const fallback = "无法读取两周进展提醒";
    const apply = (value: { alerts?: ResearchAlert[]; error?: string }) => {
      if (!controller.signal.aborted) setResult({ studentId, ...value });
    };
    void api.GET("/api/research/alerts", {
      params: { query: { studentId } }, signal: controller.signal,
    }).then(({ data, error }) => {
      apply(data ? { alerts: data } : { error: errorMessage(error, fallback) });
    }).catch(() => apply({ error: fallback }));
    return () => controller.abort();
  }, [studentId, reload]);

  const reading = result?.studentId === studentId ? result : undefined;
  const current = reading?.alerts?.filter((alert) => alert.state === "active") ?? [];
  const history = reading?.alerts?.filter((alert) => alert.history.length > 1 || alert.state === "resolved") ?? [];
  const evidenceId = `alert-evidence-${studentId}`;
  return (
    <section aria-label="两周进展提醒" className="lt-stack lt-stack--sm">
      {!reading && <Spinner label="加载两周进展提醒" />}
      {reading?.error && <Alert tone="error" title={reading.error} />}
      {!expanded && current.map((alert) => <AlertHeading key={alert.id} alert={alert} />)}
      <div className="lt-row">
        {Boolean(reading?.alerts?.length) && <Button type="button" variant="ghost" size="sm" aria-expanded={expanded}
          aria-controls={expanded ? evidenceId : undefined} onClick={() => setExpanded(!expanded)}>
          两周证据
        </Button>}
        <Button type="button" variant="outline" size="sm" onClick={() => setExemptionOpen(true)}>登记豁免</Button>
      </div>
      {expanded && (
        <section id={evidenceId} aria-label="两周证据" className="lt-stack">
          {current.map((alert) => <article key={alert.id} className="lt-stack lt-stack--sm">
            <AlertHeading alert={alert} />
            <OpenFollowUp alertId={alert.id} open={onFollowUp} />
            <Weeks studentId={studentId} weeks={alert.evidence} />
          </article>)}
          {history.length > 0 && <details>
            <summary>提醒历史</summary>
            <div className="lt-stack">
              {history.map((alert) => <AlertHistory key={alert.id} alert={alert} onFollowUp={onFollowUp} />)}
            </div>
          </details>}
        </section>
      )}
      {exemptionOpen && <ExemptionDialog studentId={studentId} close={() => setExemptionOpen(false)} saved={() => {
        setReload((value) => value + 1);
        toast.success({ title: "豁免已登记" });
        onChange?.();
      }} />}
    </section>
  );
}
