import { useEffect, useState } from "react";
import { Alert, Button, DataList, DatePicker, Empty, Link, PageLayout, Tag, Text, Toolbar } from "@bixlab/mtone";
import { errorMessage } from "../../lib/api";
import { navigate } from "../../lib/navigation";
import { useSession } from "../auth/session";
import { StudentProfileCard } from "../people/StudentDirectory";
import { planWeek, shiftPlanDate, thisPlanWeek } from "../planning/queries";
import { listReports, reportHref, type ReportList } from "./queries";

export type ReportReview = "unread" | "missing";

export function reportReview(value: unknown): ReportReview | undefined {
  return value === "unread" || value === "missing" ? value : undefined;
}

export function reportListHref(week: string, review?: ReportReview) {
  return `/reports?weekStart=${week}${review ? `&review=${review}` : ""}`;
}

export function reviewReportHref(studentId: string, week: string, review?: ReportReview, version?: number) {
  const href = reportHref(studentId, week, version);
  return review ? `${href}${version ? "&" : "?"}review=${review}` : href;
}

export function ReportsPage({ weekStart, review }: { weekStart?: string; review?: ReportReview }) {
  const { session } = useSession();
  const week = weekStart ?? thisPlanWeek();
  const showNames = session?.effective.kind === "advisor";
  const mode = showNames ? review : undefined;
  return <ReportsWeek key={`${session?.effective.accountId}:${week}:${mode === "missing"}`} week={week}
    showNames={showNames} review={mode} />;
}

function ReportsWeek({ week, showNames, review }: { week: string; showNames: boolean; review?: ReportReview }) {
  const [data, setData] = useState<ReportList>();
  const [error, setError] = useState("");
  const [reload, setReload] = useState(0);
  const missing = review === "missing";
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    const fail = (message: string) => { if (!signal.aborted) setError(message); };
    void listReports(week, signal, missing).then(({ data, error }) => {
      if (signal.aborted) return;
      if (data) setData(data);
      else fail(errorMessage(error, "无法读取周报"));
    }).catch(() => fail("无法读取周报"));
    return () => controller.abort();
  }, [week, missing, reload]);

  const changeWeek = (value?: string) => { if (value) navigate(reportListHref(value, review)); };
  const previous = shiftPlanDate(week, -7);
  const next = shiftPlanDate(week, 7);
  const items = data?.items ?? [];
  const unread = items.filter((item) => item.state === "submitted" && !item.readAt);

  return <PageLayout title="周报" subtitle={`${week} 至 ${shiftPlanDate(week, 6)}`}>
    <DataList items={review === "unread" ? unread : items} getKey={(item) => item.studentId}
      getLabel={(item) => showNames ? item.studentName : item.weekStart} loading={!data && !error}
      toolbar={<Toolbar aria-label="周报周次" start={<>
        <Button disabled={!previous || (!!data && previous < data.enabledWeek)}
          onClick={() => changeWeek(previous)}>上一周</Button>
        <DatePicker label="查看周次" value={week} min={data?.enabledWeek} max={data?.currentWeek}
          onValueChange={(value) => changeWeek(planWeek(value))} />
        <Button disabled={!next || next > (data?.currentWeek ?? thisPlanWeek())}
          onClick={() => changeWeek(next)}>下一周</Button>
      </>} end={showNames && <>
        <Button aria-pressed={!review} variant={review ? "outline" : "solid"}
          onClick={() => navigate(reportListHref(week))}>全部</Button>
        <Button aria-pressed={review === "unread"} variant={review === "unread" ? "solid" : "outline"}
          onClick={() => navigate(reportListHref(week, "unread"))}>待阅</Button>
        <Button aria-pressed={missing} variant={missing ? "solid" : "outline"}
          onClick={() => navigate(reportListHref(week, "missing"))}>待催报</Button>
      </>} />}
      empty={error ? <Alert tone="error" title={error} action={<Button onClick={() => {
        setError("");
        setReload((value) => value + 1);
      }}>重试</Button>} /> : <Empty title={missing ? "该周暂无待催报学生" : review === "unread" ? "该周暂无待阅周报" : "该周暂无可查看的周报"} />}
      renderItem={(item) => <DataList.Item title={showNames
        ? <StudentProfileCard personId={item.studentId} name={item.studentName} />
        : <Text strong>{item.weekStart} 至 {shiftPlanDate(item.weekStart, 6)}</Text>}
        trailing={<Tag tone={item.missing || (showNames && item.state === "submitted" && !item.readAt)
          ? "warning" : item.state === "submitted" ? "success" : "neutral"}>
          {item.state === "submitted" ? (showNames ? (item.readAt ? "已阅" : "待阅") : "已提交")
            : item.missing ? "缺报" : item.required ? "待提交" : "可填写"}
        </Tag>} />}
      renderActions={(item) => <Link href={reviewReportHref(item.studentId, item.weekStart, review)}>
        {item.canEdit && item.state === "draft" ? "填写周报" : "查看周报"}
      </Link>} />
  </PageLayout>;
}
