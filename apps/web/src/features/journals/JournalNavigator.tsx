import { useEffect, useState } from "react";
import { Alert, Button, Calendar, Select, Spinner, Tag } from "@bixlab/mtone";
import { ChevronLeft, ChevronRight } from "lucide-react";
import {
  formatJournalDate, shiftJournalDate, shiftJournalMonth, useJournalList,
  type JournalStudent, type JournalSummary,
} from "./queries";

export function JournalNavigator({ studentId, date, today, students, refresh, localOverviews, onOpen }: {
  studentId: string;
  date: string;
  today: string;
  students?: JournalStudent[];
  refresh: number;
  localOverviews: ReadonlyMap<string, JournalSummary>;
  onOpen: (studentId: string, date: string) => void;
}) {
  const selectedMonth = date.slice(0, 7) + "-01";
  const [month, setMonth] = useState(selectedMonth);
  const [retry, setRetry] = useState(0);
  useEffect(() => setMonth(selectedMonth), [selectedMonth]);
  const endOfMonth = shiftJournalDate(shiftJournalMonth(month, 1), -1);
  const { data: calendar, error: calendarError } = useJournalList({
    studentId, from: month, to: endOfMonth > today ? today : endOfMonth, limit: 31,
  }, refresh + retry);
  const { data: recents, error: recentsError } = useJournalList({ studentId, limit: 6 }, refresh + retry);

  const local = new Map([...localOverviews.values()].filter((entry) => entry.studentId === studentId)
    .map((entry) => [entry.date, entry]));
  const marks = new Set(calendar?.items.filter(({ filled }) => filled).map((entry) => entry.date));
  for (const overview of local.values()) {
    if (overview.filled) marks.add(overview.date);
    else marks.delete(overview.date);
  }
  const recentItems = recents && [...recents.items.filter((entry) => !local.has(entry.date)), ...local.values()]
    .sort((left, right) => right.date.localeCompare(left.date)).slice(0, 6);
  const [year, monthNumber] = month.split("-").map(Number);
  return (
    <aside className="journal-navigator" aria-label="日期和最近日志">
      <section className="journal-paper journal-calendar">
        {students && <Select
          label="选择学生" searchable value={studentId} clearable={false}
          options={students.map(({ id, name, inGroup }) => ({
            value: id,
            label: inGroup ? name : name + "（已离组）",
          }))}
          onValueChange={(value) => { if (value) onOpen(value, date); }}
          size="sm"
        />}
        <Calendar
          aria-label="日志日历" independentSelection value={date} panelDate={month}
          fullscreen={false} weekStartsOn={1} animation="none"
          disabledDate={(day) => day > today}
          onPanelChange={(day) => setMonth(day.slice(0, 7) + "-01")}
          onValueChange={(day) => { if (day && day <= today) onOpen(studentId, day); }}
          getDateDescription={(day) => marks.has(day) ? "已填写" : undefined}
          cellRender={(day) => marks.has(day) ? <span className="journal-calendar-dot" aria-hidden="true" /> : null}
          headerRender={() => (
            <div className="journal-calendar-header">
              <strong>{year}年 {monthNumber}月</strong>
              <div className="lt-row">
                <Button
                  variant="ghost" size="sm" iconOnly aria-label="上个月"
                  icon={<ChevronLeft size={15} aria-hidden="true" />}
                  onClick={() => setMonth(shiftJournalMonth(month, -1))}
                />
                <Button size="sm" variant="ghost" onClick={() => {
                  setMonth(today.slice(0, 7) + "-01");
                  onOpen(studentId, today);
                }}>今天</Button>
                <Button
                  variant="ghost" size="sm" iconOnly aria-label="下个月"
                  disabled={month.slice(0, 7) >= today.slice(0, 7)}
                  icon={<ChevronRight size={15} aria-hidden="true" />}
                  onClick={() => setMonth(shiftJournalMonth(month, 1))}
                />
              </div>
            </div>
          )}
        />
        {calendarError && <Alert tone="error" title="无法读取日历标记" action={
          <Button size="sm" onClick={() => setRetry(retry + 1)}>重试</Button>
        } />}
      </section>
      <section className="journal-paper journal-recents">
        <h3>最近日志</h3>
        {recentsError && <Alert tone="error" title={recentsError} action={
          <Button size="sm" onClick={() => setRetry(retry + 1)}>重试</Button>
        } />}
        {!recents && !recentsError && <Spinner label="加载最近日志" />}
        {recentItems?.length === 0 && <p>暂无日志</p>}
        {recentItems?.map((entry) => (
          <Button
            variant="ghost" key={entry.date} aria-current={entry.date === date ? "date" : undefined}
            className="journal-recent" onClick={() => onOpen(studentId, entry.date)}
          >
            <span className="journal-recent-title">
              <strong>{formatJournalDate(entry.date)}</strong>
              {entry.state === "pending" && <Tag size="sm" tone="warning">待审批</Tag>}
              {entry.state === "editing" && <Tag size="sm" tone="blue">修改中</Tag>}
            </span>
            <span className="journal-recent-summary">{entry.summary || "暂无正文"}</span>
          </Button>
        ))}
      </section>
    </aside>
  );
}
