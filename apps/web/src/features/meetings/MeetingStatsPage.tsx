import * as React from "react";
import {
  Alert,
  Button,
  Card,
  DatePicker,
  Empty,
  PageLayout,
  PropertyItem,
  PropertyList,
  Spinner,
  Table,
  Tag,
  Text,
} from "@bixlab/mtone";
import { PageLink as Link } from "../../lib/page-link";
import { errorMessage } from "../../lib/api";
import { useSession } from "../auth/session";
import { navigate, useRoute } from "../../lib/navigation";
import { isJournalDate } from "../journals/queries";
import { StudentProfileCard } from "../people/StudentDirectory";
import { PRESENTATION_KIND_LABELS } from "./presentation-kind";
import { getMeetingStats, type MeetingStats } from "./queries";

function formatScore(avg: number | null | undefined): string {
  if (avg === null || avg === undefined) return "—";
  return Number.isInteger(avg) ? `${avg}` : avg.toFixed(2);
}

export function MeetingStatsPage() {
  const { session } = useSession();
  const { pathname, search } = useRoute();
  const filters = new URLSearchParams(search);
  const from = filters.get("from");
  const to = filters.get("to");
  const [fromDate, setFromDate] = React.useState(isJournalDate(from) ? from : "");
  const [toDate, setToDate] = React.useState(isJournalDate(to) ? to : "");
  const [retry, setRetry] = React.useState(0);
  const [stats, setStats] = React.useState<MeetingStats | null>(null);
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState<string | null>(null);

  React.useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    setLoading(true);
    setError(null);
    void getMeetingStats({
      from: isJournalDate(from) ? from : undefined,
      to: isJournalDate(to) ? to : undefined,
    }, signal).then((res) => {
      if (signal.aborted) return;
      if (res.data) setStats(res.data);
      else setError(errorMessage(res.error, "无法加载汇报统计"));
    }).catch(() => {
      if (!signal.aborted) setError("无法加载汇报统计");
    }).finally(() => {
      if (!signal.aborted) setLoading(false);
    });
    return () => controller.abort();
  }, [from, to, retry]);

  function applyDates(start: string, end: string) {
    const params = new URLSearchParams();
    if (start) params.set("from", start);
    if (end) params.set("to", end);
    const query = params.toString();
    navigate(query ? pathname + "?" + query : pathname, { replace: true });
  }

  const selfStats = stats?.members.find((m) => m.isSelf);
  const showScoreColumn = Boolean(
    stats?.members.some((m) => m.averageScore !== undefined),
  );

  return (
    <PageLayout
      title="汇报统计"
      bordered={false}
      actions={
        <div className="lt-row">
          <DatePicker
            value={fromDate}
            onValueChange={setFromDate}
            placeholder="开始日期"
            clearable
          />
          <DatePicker
            value={toDate}
            onValueChange={setToDate}
            placeholder="结束日期"
            clearable
          />
          <Button
            variant="solid"
            tone="accent"
            onClick={() => {
              applyDates(fromDate, toDate);
            }}
          >
            筛选
          </Button>
          {(fromDate || toDate) && (
            <Button
              variant="ghost"
              onClick={() => {
                setFromDate("");
                setToDate("");
                applyDates("", "");
              }}
            >
              重置
            </Button>
          )}
        </div>
      }
    >
      <div className="lt-stack">
        {error && <Alert tone="error" title={error}
          action={<Button size="sm" onClick={() => setRetry((count) => count + 1)}>重试</Button>} />}
        {loading ? (
          <Spinner label="加载统计" />
        ) : !stats ? null : (
          <>
            {session?.effective.kind === "student" && selfStats && (
              <Card title="我的汇报统计">
                <PropertyList>
                  <PropertyItem label="有效汇报次数">{selfStats.effectiveCount}</PropertyItem>
                  <PropertyItem label="个人均分">
                    {formatScore(selfStats.averageScore)}
                  </PropertyItem>
                  <PropertyItem label="汇报日期">
                    {selfStats.dates.length > 0 ? selfStats.dates.join("、") : "—"}
                  </PropertyItem>
                </PropertyList>
              </Card>
            )}

            <Card title="组内有效汇报">
              {stats.members.length === 0 ? (
                <Empty title="所选期间暂无成员数据" />
              ) : (
                <div className="lt-table-wrap">
                  <Table bordered highlightOnHover>
                    <thead>
                      <tr>
                        <th>成员</th>
                        <th>有效次数</th>
                        {showScoreColumn && <th>均分</th>}
                        <th>汇报场次与日期</th>
                      </tr>
                    </thead>
                    <tbody>
                      {stats.members.map((member) => (
                        <tr key={member.personId}>
                          <td>
                            <div className="lt-row">
                              <StudentProfileCard
                                personId={member.personId}
                                name={member.name}
                                label={<Text strong>{member.name}</Text>}
                                fallback={<Text strong>{member.name}</Text>}
                              />
                              {member.isSelf && <Tag tone="info">本人</Tag>}
                            </div>
                          </td>
                          <td>{member.effectiveCount}</td>
                          {showScoreColumn && (
                            <td>
                              {member.averageScore !== undefined
                                ? formatScore(member.averageScore)
                                : "—"}
                            </td>
                          )}
                          <td>
                            {member.presentations.length === 0 ? (
                              <Text muted>—</Text>
                            ) : (
                              <div className="lt-row">
                                {member.presentations.map((pr) => (
                                  <Tag
                                    key={pr.id}
                                    tone={pr.kind === "work" ? "processing" : "info"}
                                  >
                                    <Link href={`/presentations/${pr.id}`}>
                                      {pr.heldDate} · {PRESENTATION_KIND_LABELS[pr.kind]}
                                      {pr.score !== undefined ? ` · ${pr.score}分` : ""}
                                    </Link>
                                  </Tag>
                                ))}
                              </div>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </Table>
                </div>
              )}
            </Card>
          </>
        )}
      </div>
    </PageLayout>
  );
}
