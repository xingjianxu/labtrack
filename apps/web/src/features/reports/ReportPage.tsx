import { useEffect, useRef, useState } from "react";
import {
  Alert, Button, Card, DatePicker, Form, Input, PageLayout, Select, Spinner, Tag, Text, useToast,
} from "@bixlab/mtone";
import { PageLink as Link } from "../../lib/page-link";
import { api, errorMessage } from "../../lib/api";
import { useSession } from "../auth/session";
import { useUnsavedChanges } from "../auth/useUnsavedChanges";
import { journalHref } from "../journals/queries";
import { StudentProfileCard } from "../people/StudentDirectory";
import { shiftPlanDate } from "../planning/queries";
import { WeekPlan } from "../planning/WeekPlan";
import { emptyTask, statusLabels, TaskFields, taskTopicOptions, type Task } from "../tasks/TaskFields";
import { reportListHref, reviewReportHref, type ReportReview } from "./ReportsPage";
import { ProgressAttribution, ProgressReview, ReviewActions, ReviewTasks } from "./ReviewActions";
import {
  getReport, listReports, reportHref, writeReport, type NextPlan, type ProgressInput, type Report,
  type ReportList, type ReportTarget, type ReportWrite,
} from "./queries";

type PageProps = ReportTarget & { version?: number; review?: ReportReview };
type Action = "save" | "submit" | "revise";
type DraftProgress = Report["progressDraft"][number];
type DraftPlan = Report["nextPlans"][number];

export function ReportPage(props: PageProps) {
  const { session } = useSession();
  const showName = session?.effective.kind === "advisor";
  const review = showName ? props.review : undefined;
  return <ReportDetail
    key={`${session?.effective.accountId}:${props.studentId}:${props.weekStart}:${props.version}:${review === "missing"}`}
    {...props} review={review} showName={showName} />;
}

function ReportDetail({ studentId, weekStart, version, review, showName }: PageProps & { showName: boolean }) {
  const [report, setReport] = useState<Report>();
  const [roster, setRoster] = useState<ReportList["items"]>([]);
  const [error, setError] = useState("");
  const [reload, setReload] = useState(0);
  const [revising, setRevising] = useState(false);
  const [editorGeneration, setEditorGeneration] = useState(0);

  const refreshReview = () => setReload((value) => value + 1);
  const refresh = () => {
    setReport(undefined);
    setError("");
    refreshReview();
  };

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    const fail = (message: string) => {
      if (!signal.aborted) {
        setReport(undefined);
        setError(message);
      }
    };
    void getReport({ studentId, weekStart }, signal, version).then(({ data, error }) => {
      if (signal.aborted) return;
      if (data) setReport(data);
      else fail(errorMessage(error, "无法读取周报"));
    }).catch(() => fail("无法读取周报"));
    return () => controller.abort();
  }, [studentId, weekStart, version, reload]);

  const missing = review === "missing";
  useEffect(() => {
    if (!showName) return;
    const controller = new AbortController();
    const { signal } = controller;
    void listReports(weekStart, signal, missing).then(({ data }) => {
      if (!signal.aborted) setRoster(data?.items ?? []);
    }).catch(() => { if (!signal.aborted) setRoster([]); });
    return () => controller.abort();
  }, [showName, weekStart, missing]);

  const position = roster.findIndex((item) => item.studentId === studentId);
  const next = position === -1 ? undefined : roster.slice(position + 1)
    .find((item) => missing ? item.missing
      : item.state === "submitted" && (review !== "unread" || !item.readAt));
  const editing = report?.canEdit && (report.state === "draft" || revising);
  return <PageLayout title="周报详情" actions={
    <div className="lt-row">
      <Link href={reportListHref(weekStart, review)}>返回周报</Link>
      {next && <Link href={reviewReportHref(next.studentId, next.weekStart, review)}>下一人</Link>}
    </div>
  }>
    <div className="lt-stack">
      {error && <Alert tone="error" title={error} action={<Button onClick={refresh}>重试</Button>} />}
      {!error && !report && <Spinner label="加载周报" />}
      {report && <>
        <div className="lt-row">
          {showName && <StudentProfileCard personId={report.studentId} name={report.studentName} />}
          <Text strong>{report.weekStart} 至 {shiftPlanDate(report.weekStart, 6)}</Text>
          <Tag tone={report.state === "submitted" ? "success" : report.missing ? "warning" : "neutral"}>
            {report.state === "submitted" ? "已提交" : report.missing ? "缺报" : "草稿"}
          </Tag>
          {report.state === "submitted" && report.canEdit && !revising &&
            <Button onClick={() => setRevising(true)}>创建修订</Button>}
        </div>
        <ReviewActions key={report.version} report={report} onChanged={refreshReview}
          onRead={(readAt) => setReport((current) => current?.version === report.version ? { ...current, readAt } : current)} />
        {report.history.length > 0 && <div className="lt-row">
          <Text strong>提交版本</Text>
          {report.history.map((entry) => (
            <Link key={entry.version} href={reviewReportHref(studentId, weekStart, review, entry.version)}
              aria-current={entry.version === version ? "page" : undefined}>版本 {entry.version}</Link>
          ))}
          {version && <Link href={reviewReportHref(studentId, weekStart, review)}>返回当前版本</Link>}
        </div>}
        {editing ? <ReportEditor key={editorGeneration} report={report}
          cancel={revising ? () => setRevising(false) : undefined}
          rebased={(data) => { setReport(data); setRevising(data.state === "submitted"); }}
          saved={(data) => {
            setReport(data);
            setRevising(false);
            setEditorGeneration((generation) => generation + 1);
          }} />
          : <ReportContent report={report} refresh={refreshReview} />}
        {report.canReview && <ReviewTasks studentId={studentId} />}
        <ReportSources report={report} />
      </>}
    </div>
  </PageLayout>;
}

const manualFields = {
  summary: "工作总结",
  difficulties: "困难与指导需求",
  noProgressReason: "暂无关键进展原因",
  nextPlanReason: "暂无下周安排原因",
} as const;
type Manual = Record<keyof typeof manualFields, string>;

function reportManual(report: Report): Manual {
  return {
    summary: report.summary, difficulties: report.difficulties, noProgressReason: report.noProgressReason,
    nextPlanReason: report.nextPlanReason,
  };
}

function reportProgress(report: Report): DraftProgress[] {
  return report.state === "draft" ? report.progressDraft : report.progress.map(({ id }) => ({ id }));
}

function ReportEditor({ report, saved, rebased, cancel }: {
  report: Report;
  saved: (report: Report) => void;
  rebased: (report: Report) => void;
  cancel?: () => void;
}) {
  const toast = useToast();
  const [manual, setManual] = useState(() => reportManual(report));
  const [progress, setProgress] = useState(() => reportProgress(report));
  const [changesProgress, setChangesProgress] = useState(false);
  const [plans, setPlans] = useState<DraftPlan[]>(report.nextPlans);
  const [changesPlans, setChangesPlans] = useState(false);
  const [availableTasks, setAvailableTasks] = useState<Task[]>();
  const [taskError, setTaskError] = useState("");
  const [refreshTasks, setRefreshTasks] = useState(0);
  const [busy, setBusy] = useState(false);
  const writing = useRef(false);
  const [error, setError] = useState("");
  const [conflict, setConflict] = useState(false);
  const [latest, setLatest] = useState<Report>();
  const [reading, setReading] = useState(false);
  const [prior, setPrior] = useState<Report["progress"]>();
  const [priorError, setPriorError] = useState("");
  const studentId = report.studentId;
  const manualKeys = Object.keys(manualFields) as Array<keyof Manual>;
  const dirty = changesProgress || changesPlans || manualKeys.some((field) => manual[field] !== report[field]);
  const { dialog: leaveConfirmation, confirmLeave } = useUnsavedChanges(dirty);
  const needsTasks = plans.some((plan) => "unavailable" in plan || "taskId" in plan);

  useEffect(() => {
    if (!needsTasks) return;
    const controller = new AbortController();
    const { signal } = controller;
    setAvailableTasks(undefined);
    setTaskError("");
    void api.GET("/api/tasks", { params: { query: { assigneeId: studentId, executableOnly: true } }, signal }).then(({ data, error }) => {
      if (signal.aborted) return;
      if (!data) {
        setTaskError(errorMessage(error, "无法读取可关联的任务"));
        return;
      }
      const eligible = data.filter((task) => task.assignee.id === studentId && task.disposition.state === "active"
        && task.status !== "completed" && task.confirmation !== "declined");
      const eligibleIds = new Set(eligible.map((task) => task.id));
      setAvailableTasks(eligible);
      setPlans((current) => current.map((plan) => !("unavailable" in plan) && plan.taskId && !eligibleIds.has(plan.taskId)
        ? { unavailable: true, goal: plan.goal, dueDate: plan.dueDate ?? null }
        : plan));
    }).catch(() => { if (!signal.aborted) setTaskError("无法读取可关联的任务"); });
    return () => controller.abort();
  }, [studentId, needsTasks, refreshTasks]);

  function changeProgress(value: DraftProgress[]) {
    setProgress(value);
    setChangesProgress(true);
  }

  function changePlans(value: DraftPlan[]) {
    setPlans(value);
    setChangesPlans(true);
  }

  async function previousProgress() {
    const weekStart = shiftPlanDate(report.weekStart, -7);
    if (!weekStart) return;
    try {
      const response = await getReport({ studentId, weekStart });
      if (!response.data && response.response.status !== 404) {
        setPriorError(errorMessage(response.error, "无法读取上周进展"));
        return;
      }
      setPriorError("");
      setPrior(response.data?.progress.filter((item) => item.valid && item.sourceId !== null) ?? []);
    } catch {
      setPriorError("无法读取上周进展");
    }
  }

  async function readLatest() {
    if (reading || writing.current) return;
    setReading(true);
    try {
      const response = await getReport({ studentId, weekStart: report.weekStart });
      if (response.data) setLatest(response.data);
      else setError(errorMessage(response.error, "无法读取最新周报，请重试"));
    } catch {
      setError("无法连接服务，草稿仍保留。请重试。");
    } finally {
      setReading(false);
    }
  }

  function acceptLatest() {
    if (!latest?.canEdit) return;
    const nextManual = reportManual(latest);
    for (const field of manualKeys) {
      if (manual[field] !== report[field]) nextManual[field] = manual[field];
    }
    setManual(nextManual);
    if (!changesProgress) setProgress(reportProgress(latest));
    if (!changesPlans) setPlans(latest.nextPlans);
    setLatest(undefined);
    setConflict(false);
    setError("");
    setRefreshTasks((value) => value + 1);
    rebased(latest);
  }

  async function save(action: Action) {
    if (writing.current || reading || latest) return;
    if ((action !== "save" || changesProgress) && progress.some((item) => "unavailable" in item)) {
      setError("部分进展来源已不可用，请移除或更换");
      return;
    }
    if ((action !== "save" || changesPlans) && plans.some((item) => "unavailable" in item)) {
      setError("部分下周计划关联任务已不可用，请移除或更换");
      return;
    }
    writing.current = true;
    setBusy(true);
    setError("");
    setConflict(false);
    try {
      const body: ReportWrite = {
        version: report.version, ...manual,
        ...(changesProgress && { progress: progress.filter((item): item is ProgressInput =>
          !("unavailable" in item) && ("id" in item || !!item.conclusion.trim())) }),
        ...(changesPlans && { nextPlans: plans.filter((plan): plan is NextPlan =>
          !("unavailable" in plan) && !!plan.goal.trim()) }),
      };
      const response = await writeReport({ studentId, weekStart: report.weekStart }, action, body);
      if (!response.data) {
        setConflict(response.response.status === 409);
        if (needsTasks && [404, 422].includes(response.response.status)) setRefreshTasks((value) => value + 1);
        setError(errorMessage(response.error, "无法保存周报"));
        return;
      }
      toast.success({ title: action === "save" ? "草稿已保存" : action === "submit" ? "周报已提交" : "修订已保存" });
      saved(response.data);
    } catch {
      setError("无法连接服务，草稿仍保留。请重试。");
    } finally {
      writing.current = false;
      setBusy(false);
    }
  }

  const editableProgress = progress.length ? progress : [{ conclusion: "" }];
  const sourceOptions = [
    { value: "none", label: "无来源" },
    ...report.journals.map((journal) => ({ value: journal.id, label: `${journal.date} 实验日志` })),
    ...report.tasks.filter((task) => task.canCite).map((task) => ({
      value: task.id, label: `${task.title} · ${eventLabel(task)}`,
    })),
  ];
  const allProgress = [...report.progress, ...prior ?? []];
  const topicOptions = [{ value: "independent", label: "独立进展" }, ...taskTopicOptions(report.eligibleTopics)];
  return <div className="lt-stack">
    {leaveConfirmation}
    {error && <Alert tone="error" title={error}
      action={conflict && <Button loading={reading} onClick={() => void readLatest()}>查看最新版</Button>} />}
    {latest && <Card title="最新周报">
      <div className="lt-stack">
        <ReportContent report={latest} refresh={() => void readLatest()} />
        <div className="lt-row lt-row--between">
          <Button variant="ghost" onClick={() => saved(latest)}>放弃草稿并载入最新版</Button>
          {latest.canEdit && <Button variant="solid" tone="accent" onClick={acceptLatest}>核对完成，继续编辑</Button>}
        </div>
      </div>
    </Card>}
    <ReportText label={manualFields.summary} value={manual.summary} disabled={busy}
      onChange={(summary) => setManual({ ...manual, summary })} />
    <section className="lt-stack lt-stack--sm" aria-label="关键进展">
      <Text strong>关键进展</Text>
      {editableProgress.map((item, index) => {
        const update = (entry: ProgressInput) => changeProgress(editableProgress.map((existing, i) =>
          i === index ? entry : existing));
        if ("unavailable" in item) {
          return <div className="lt-stack lt-stack--sm" key={index}>
            <Alert tone="warning" title="进展来源已不可用" />
            {item.conclusion && <Text>{item.conclusion}</Text>}
            {item.conclusion && sourceOptions.length > 1 && <Select label="更换进展来源" value=""
              options={sourceOptions.slice(1)} disabled={busy}
              onValueChange={(sourceId) => {
                if (sourceId && item.conclusion) update({ conclusion: item.conclusion, sourceId });
              }} />}
            <Button size="sm" variant="ghost" disabled={busy}
              onClick={() => changeProgress(progress.filter((_, i) => i !== index))}>移除失权进展</Button>
          </div>;
        }
        if ("id" in item) {
          const known = allProgress.find((entry) => entry.id === item.id);
          return <div className="lt-row" key={item.id}>
            <Text>{known?.conclusion ?? "已引用的进展"}</Text>
            {known && <time dateTime={known.weekStart}>{known.weekStart}</time>}
            <Button size="sm" variant="ghost" disabled={busy}
              onClick={() => changeProgress(progress.filter((_, i) => i !== index))}>移除进展引用</Button>
          </div>;
        }
        const ref = item.sourceId && !sourceOptions.some((option) => option.value === item.sourceId)
          ? [...sourceOptions, { value: item.sourceId, label: "已选择的来源" }] : sourceOptions;
        const taskSource = item.taskId || report.tasks.some((task) => task.id === item.sourceId);
        const currentWeekSource = !item.sourceId || report.journals.some((entry) => entry.id === item.sourceId);
        const eligibleTopic = report.eligibleTopics.find(({ id }) => id === item.topicId);
        return <div className="lt-stack lt-stack--sm" key={index}>
          <ReportText label={index === 0 ? "关键进展" : `关键进展 ${index + 1}`} value={item.conclusion}
            disabled={busy} onChange={(conclusion) => update({ ...item, conclusion })} />
          <Select label="进展来源" value={item.sourceId ?? "none"} options={ref} disabled={busy}
            onValueChange={(value) => {
              if (value === item.sourceId) return;
              update({
                conclusion: item.conclusion, ...(value && value !== "none" && { sourceId: value }),
                ...(!report.tasks.some((task) => task.id === value) && eligibleTopic && { topicId: eligibleTopic.id }),
              });
            }} />
          {!taskSource && currentWeekSource && topicOptions.length > 1 &&
            <Select label="进展归属课题" value={eligibleTopic?.id ?? "independent"}
            options={topicOptions} disabled={busy}
            onValueChange={(value) => {
              const { topicId: _topicId, ...remaining } = item;
              update({ ...remaining, ...(value && value !== "independent" && { topicId: value }) });
            }} />}
          {progress.length > 1 && <Button size="sm" variant="ghost" disabled={busy}
            onClick={() => changeProgress(progress.filter((_, i) => i !== index))}>移除进展</Button>}
        </div>;
      })}
      <div className="lt-row">
        <Button disabled={busy || editableProgress.length >= 50}
          onClick={() => changeProgress([...editableProgress, { conclusion: "" }])}>添加进展</Button>
        <Button disabled={busy} onClick={() => void previousProgress()}>引用上周进展</Button>
      </div>
      {priorError && <Alert tone="error" title={priorError} />}
      {prior && (prior.length ? <Select searchable label="选择上周进展" value="" disabled={busy}
        options={prior.filter((item) => !progress.some((current) => "id" in current && current.id === item.id))
          .map(({ id, conclusion }) => ({ value: id, label: conclusion }))}
        onValueChange={(id) => { if (id) changeProgress([...progress, { id }]); }} />
        : <Text muted>上周暂无可引用的进展</Text>)}
    </section>
    <ReportText label={manualFields.noProgressReason} value={manual.noProgressReason} disabled={busy}
      onChange={(noProgressReason) => setManual({ ...manual, noProgressReason })} />
    <ReportText label={manualFields.difficulties} value={manual.difficulties} disabled={busy}
      onChange={(difficulties) => setManual({ ...manual, difficulties })} />
    <section className="lt-stack lt-stack--sm" aria-label="下周计划">
      <Text strong>下周计划</Text>
      <PlanItems items={report.nextItems} />
      <NextPlanEditor plans={plans} available={availableTasks} error={taskError} changed={changePlans} disabled={busy} />
      <ReportText label={manualFields.nextPlanReason} value={manual.nextPlanReason} disabled={busy}
        onChange={(nextPlanReason) => setManual({ ...manual, nextPlanReason })} />
    </section>
    <div className="lt-row">
      {report.state === "draft" && <Button disabled={busy || reading || !!latest} onClick={() => void save("save")}>保存草稿</Button>}
      <Button variant="solid" tone="accent" disabled={busy || reading || !!latest} onClick={() => void save(
        report.state === "draft" ? "submit" : "revise")}>{report.state === "draft" ? "提交周报" : "保存修订"}</Button>
      {cancel && <Button disabled={busy} onClick={async () => { if (await confirmLeave()) cancel(); }}>取消修订</Button>}
    </div>
  </div>;
}

function ReportText({ label, value, disabled, onChange }: {
  label: string; value: string; disabled: boolean; onChange: (value: string) => void;
}) {
  return <Form.Item label={label}>
    <Input.TextArea aria-label={label} value={value} maxLength={4000} disabled={disabled}
      onChange={(event) => onChange(event.target.value)} />
  </Form.Item>;
}

function NextPlanEditor({ plans, available, error, changed, disabled }: {
  plans: DraftPlan[];
  available?: Task[];
  error: string;
  changed: (plans: DraftPlan[]) => void;
  disabled: boolean;
}) {
  const options = (available ?? []).map((task) => ({ value: task.id, label: task.title }));
  return <>
    {error && plans.some((plan) => "unavailable" in plan || "taskId" in plan) && <Alert tone="error" title={error} />}
    {plans.map((plan, index) => {
      const update = (input: NextPlan) => changed(plans.map((existing, i) => i === index ? input : existing));
      if ("unavailable" in plan) {
        return <div className="lt-stack lt-stack--sm" key={index}>
          <Alert tone="warning" title="下周计划关联任务已不可用" />
          <Text>{plan.goal}{plan.dueDate && ` · ${plan.dueDate}`}</Text>
          <Select label="更换关联任务" value="" disabled={disabled || !available}
            options={options}
            onValueChange={(taskId) => { if (taskId) update({ goal: plan.goal, dueDate: plan.dueDate, taskId }); }} />
          <div className="lt-row">
            <Button size="sm" variant="outline" disabled={disabled}
              onClick={() => update({ goal: plan.goal, dueDate: plan.dueDate })}>改为独立事项</Button>
            <Button size="sm" variant="ghost" disabled={disabled}
              onClick={() => changed(plans.filter((_, i) => i !== index))}>移除下周事项</Button>
          </div>
        </div>;
      }
      const mode = plan.newTask ? "new" : "taskId" in plan ? "existing" : "standalone";
      return <div className="lt-stack lt-stack--sm" key={index}>
        <ReportText label={index === 0 ? "下周目标" : `下周目标 ${index + 1}`} value={plan.goal}
          disabled={disabled} onChange={(goal) => update({ ...plan, goal })} />
        <DatePicker label="计划日期" value={plan.dueDate ?? ""} clearable disabled={disabled}
          onValueChange={(date) => update({ ...plan, dueDate: date || null })} />
        <Select label="计划类型" value={mode} disabled={disabled} options={[
          { value: "standalone", label: "独立事项" }, { value: "existing", label: "关联已有任务" },
          { value: "new", label: "新建任务" },
        ]} onValueChange={(mode) => update({ goal: plan.goal, dueDate: plan.dueDate,
          ...(mode === "existing" && { taskId: "" }),
          ...(mode === "new" && { newTask: { ...emptyTask, title: plan.goal } }),
        })} />
        {mode === "existing" && <Select label="关联任务" value={plan.taskId ?? ""}
          disabled={disabled || !available} options={options}
          onValueChange={(taskId) => update({ ...plan, taskId: taskId ?? "" })} />}
        {plan.newTask && <div inert={disabled}>
          <TaskFields value={{ ...emptyTask, ...plan.newTask, dueDate: plan.newTask.dueDate ?? null }}
            onChange={(newTask) => update({ ...plan, newTask })} showDueDate />
        </div>}
        <Button size="sm" variant="ghost" disabled={disabled}
          onClick={() => changed(plans.filter((_, i) => i !== index))}>移除下周事项</Button>
      </div>;
    })}
    <Button disabled={disabled || plans.length >= 50} onClick={() => changed([...plans, { goal: "" }])}>添加下周事项</Button>
  </>;
}

const itemResults = { completed: "完成", partial: "部分完成", incomplete: "未完成", cancelled: "取消" };

function PlanItems({ items }: { items: Report["items"] }) {
  if (!items.length) return null;
  return <ul className="lt-stack lt-stack--sm">
    {items.map((item) => <li key={item.id}>
      <div className="lt-row">
        <Text strong>{item.goal}</Text>
        {item.dueDate && <time dateTime={item.dueDate}>{item.dueDate}</time>}
        {item.taskId && <Link href={`/tasks/${item.taskId}`}>打开任务</Link>}
        {item.result && <Tag>{itemResults[item.result]}</Tag>}
        {item.deferred && <Tag>已暂缓</Tag>}
      </div>
      {item.reason && <Text>{item.reason}</Text>}
      {item.adjustments.length > 0 && <details>
        <summary>原计划与调整</summary>
        <ul className="lt-stack lt-stack--sm">
          <li>{item.originalGoal}{item.originalDueDate && ` · ${item.originalDueDate}`}</li>
          {item.adjustments.map((adjustment) => <li key={adjustment.version}>
            {adjustment.goal}{adjustment.dueDate && ` · ${adjustment.dueDate}`}
          </li>)}
        </ul>
      </details>}
    </li>)}
  </ul>;
}

function ReportContent({ report, refresh }: { report: Report; refresh: () => void }) {
  return <div className="lt-stack">
    {report.summary && <section><Text strong>工作总结</Text><p>{report.summary}</p></section>}
    {report.difficulties && <section><Text strong>困难与指导需求</Text><p>{report.difficulties}</p></section>}
    <section className="lt-stack lt-stack--sm" aria-label="关键进展">
      <Text strong>关键进展</Text>
      {report.noProgressReason && <Text>{report.noProgressReason}</Text>}
      {report.progress.length > 0 && <ul className="lt-stack lt-stack--sm">
        {report.progress.map((progress) => <li key={progress.id}>
          <div className="lt-row">
            <Text>{progress.conclusion}</Text>
            <ProgressAttribution attribution={progress.attribution} />
            {progress.weekStart !== report.weekStart && <time dateTime={progress.weekStart}>{progress.weekStart}</time>}
            {!progress.valid && <Tag tone="warning">已失效</Tag>}
            {progress.reportWeekStart !== report.weekStart
              && <Link href={reportHref(report.studentId, progress.reportWeekStart)}>首次填报周报</Link>}
            {progress.taskId && <Link href={`/tasks/${progress.taskId}`}>来源任务</Link>}
            {progress.sourceKind === "journal" && report.journals.find((journal) => journal.id === progress.sourceId)
              && <Link href={journalHref(report.studentId, report.journals.find(
                (journal) => journal.id === progress.sourceId)!.date)}>来源日志</Link>}
          </div>
          <ProgressReview progress={progress} canReview={report.canReview} onChanged={refresh} />
        </li>)}
      </ul>}
      {report.state === "draft" && report.progressDraft.map((item, index) => <div className="lt-row" key={index}>
        {"unavailable" in item && <Tag tone="warning">进展来源已不可用</Tag>}
        {"id" in item ? <Text>已引用的进展</Text> : item.conclusion && <Text>{item.conclusion}</Text>}
      </div>)}
    </section>
    <section className="lt-stack lt-stack--sm" aria-label="下周计划">
      <Text strong>下周计划</Text>
      <PlanItems items={report.nextItems} />
      {report.nextPlans.map((plan, index) => <div className="lt-row" key={index}>
        <Text>{plan.goal}</Text>
        {"unavailable" in plan ? <Tag tone="warning">下周计划关联任务已不可用</Tag>
          : plan.taskId && <Link href={`/tasks/${plan.taskId}`}>打开任务</Link>}
      </div>)}
      {report.nextPlanReason && <Text>{report.nextPlanReason}</Text>}
    </section>
  </div>;
}

const taskEvents: Record<string, string> = {
  created: "新增任务", updated: "更新任务", confirmed: "已确认", declined: "不采纳",
  topic_changed: "调整课题归属", attachment_added: "添加附件", attachment_replaced: "替换附件",
  attachment_unlinked: "撤下附件", deadline_requested: "申请改期", deadline_approved: "批准改期",
  deadline_rejected: "驳回改期", reassigned: "转派任务", task_log: "任务日志", log_updated: "更新任务日志", overdue: "超期",
  awaiting_review: "待验收", disposition_changed: "任务处置",
};

function eventLabel(task: Report["tasks"][number]) {
  return taskEvents[task.kind] ?? statusLabels[task.status];
}

function ReportSources({ report }: { report: Report }) {
  const tasksByTopic = new Map<string | null, Report["tasks"]>();
  for (const task of report.tasks) {
    const list = tasksByTopic.get(task.topicId) ?? [];
    list.push(task);
    tasksByTopic.set(task.topicId, list);
  }
  return <>
    <section className="lt-stack lt-stack--sm" aria-label="本周计划执行">
      <Text strong>本周计划执行</Text>
      {report.canEdit && report.state === "draft"
        ? <WeekPlan studentId={report.studentId} weekStart={report.weekStart} />
        : <PlanItems items={report.items} />}
    </section>
    {!!report.tasks.length && <section className="lt-stack lt-stack--sm" aria-label="任务与材料">
      <Text strong>任务与材料</Text>
      {[...tasksByTopic.entries()].map(([topic, tasks]) => <div className="lt-stack lt-stack--sm" key={topic ?? "independent"}>
        <Text strong>{tasks[0]?.topicTitle ?? "独立事项"}</Text>
        <ul className="lt-stack lt-stack--sm">
          {tasks.map((task) => <li key={task.id}>
            <div className="lt-row">
              <Link href={`/tasks/${task.taskId}`}>{task.title}</Link>
              <Tag>{eventLabel(task)}</Tag>
              {task.kind === "overdue" && task.status === "pending_review" && <Tag>待验收</Tag>}
              {task.dueDate && <Text muted>截止 {task.dueDate}</Text>}
            </div>
            {task.summary && <Text>{task.summary}</Text>}
          </li>)}
        </ul>
      </div>)}
    </section>}
    {!!report.journals.length && <section className="lt-stack lt-stack--sm" aria-label="实验日志">
      <Text strong>实验日志</Text>
      <ul className="lt-stack lt-stack--sm">
        {report.journals.map((journal) => <li key={journal.id}>
          <Link href={journalHref(report.studentId, journal.date)}>{journal.date}</Link>
          <p>{journal.summary}</p>
        </li>)}
      </ul>
    </section>}
  </>;
}
