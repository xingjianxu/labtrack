import { useEffect, useState } from "react";
import { Alert, Button, DataList, DatePicker, Empty, Link, PageLayout, Tag, Text, Toolbar } from "@bixlab/mtone";
import { errorMessage } from "../../lib/api";
import { navigate } from "../../lib/navigation";
import { useSession } from "../auth/session";
import { StudentProfileCard } from "../people/StudentDirectory";
import { planWeek, shiftPlanDate, thisPlanWeek } from "../planning/queries";
import { listReports, reportHref, type ReportList } from "./queries";

export function ReportsPage({ weekStart }: { weekStart?: string }) {
  const { session } = useSession();
  const week = weekStart ?? thisPlanWeek();
  return <ReportsWeek key={`${session?.effective.accountId}:${week}`} week={week}
    showNames={session?.effective.kind === "advisor"} />;
}

function ReportsWeek({ week, showNames }: { week: string; showNames: boolean }) {
  const [data, setData] = useState<ReportList>();
  const [error, setError] = useState("");
  const [reload, setReload] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    const fail = (message: string) => { if (!signal.aborted) setError(message); };
    void listReports(week, signal).then(({ data, error }) => {
      if (signal.aborted) return;
      if (data) setData(data);
      else fail(errorMessage(error, "无法读取周报"));
    }).catch(() => fail("无法读取周报"));
    return () => controller.abort();
  }, [week, reload]);

  const changeWeek = (value?: string) => { if (value) navigate(`/reports?weekStart=${value}`); };
  const previous = shiftPlanDate(week, -7);
  const next = shiftPlanDate(week, 7);

  return <PageLayout title="周报" subtitle={`${week} 至 ${shiftPlanDate(week, 6)}`}>
    <DataList items={data?.items ?? []} getKey={(item) => item.studentId}
      getLabel={(item) => showNames ? item.studentName : item.weekStart} loading={!data && !error}
      toolbar={<Toolbar aria-label="周报周次" start={<>
        <Button disabled={!previous || (!!data && previous < data.enabledWeek)}
          onClick={() => changeWeek(previous)}>上一周</Button>
        <DatePicker label="查看周次" value={week} min={data?.enabledWeek} max={data?.currentWeek}
          onValueChange={(value) => changeWeek(planWeek(value))} />
        <Button disabled={!next || next > (data?.currentWeek ?? thisPlanWeek())}
          onClick={() => changeWeek(next)}>下一周</Button>
      </>} />}
      empty={error ? <Alert tone="error" title={error} action={<Button onClick={() => {
        setError("");
        setReload((value) => value + 1);
      }}>重试</Button>} /> : <Empty title="该周暂无可查看的周报" />}
      renderItem={(item) => <DataList.Item title={showNames
        ? <StudentProfileCard personId={item.studentId} name={item.studentName} />
        : <Text strong>{item.weekStart} 至 {shiftPlanDate(item.weekStart, 6)}</Text>}
        trailing={<Tag tone={item.state === "submitted" ? "success" : item.missing ? "warning" : "neutral"}>
          {item.state === "submitted" ? "已提交" : item.missing ? "缺报" : item.required ? "待提交" : "可填写"}
        </Tag>} />}
      renderActions={(item) => <Link href={reportHref(item.studentId, item.weekStart)}>
        {item.canEdit && item.state === "draft" ? "填写周报" : "查看周报"}
      </Link>} />
  </PageLayout>;
}
