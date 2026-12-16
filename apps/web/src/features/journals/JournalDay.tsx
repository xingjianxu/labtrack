import { useState } from "react";
import {
  Alert, Button, ButtonGroup, DatePicker, Empty, Progress, Spinner, Tag, TagToggleGroup,
  type TagTone,
} from "@bixlab/mtone";
import { ArrowUpRight, ChevronLeft, ChevronRight, MessageCircle } from "lucide-react";
import { StudentProfileCard } from "../people/StudentDirectory";
import { journalTime, shiftJournalDate, useJournalDay, type JournalSummary } from "./queries";
import "./day.css";

type DayFilter = "全部" | "已填写" | "未填写";
type DayState = DayFilter | "修改中" | "待审批";

const stateTone: Record<Exclude<DayState, "全部">, TagTone> = {
  已填写: "success",
  未填写: "neutral",
  修改中: "blue",
  待审批: "warning",
};

const weekdayFormat = new Intl.DateTimeFormat("zh-CN", { weekday: "long", timeZone: "UTC" });

function describeState(entry: JournalSummary | undefined) {
  if (entry?.state === "editing") return "修改中";
  if (entry?.state === "pending") return "待审批";
  return entry?.filled ? "已填写" : "未填写";
}

export function JournalDay({ date, today, refresh, onOpen, onDate }: {
  date: string;
  today: string;
  refresh: number;
  onOpen: (id: string, date: string) => void;
  onDate: (date: string) => void;
}) {
  const [filter, setFilter] = useState<DayFilter>("全部");
  const [retry, setRetry] = useState(0);
  const { data, error } = useJournalDay(date, refresh + retry);
  const [year, month, day] = date.split("-").map(Number);
  const weekday = weekdayFormat.format(new Date(date + "T00:00:00Z"));
  const entries = new Map(data?.items.map((entry) => [entry.studentId, entry]));
  const students = data?.students.filter((student) =>
    student.inGroup || (date < today && entries.has(student.id))) ?? [];
  const filled = students.filter((student) => entries.get(student.id)?.filled).length;
  const unfilled = students.length - filled;
  const visibleStudents = filter === "全部" ? students : students.filter((student) =>
    Boolean(entries.get(student.id)?.filled) === (filter === "已填写"));

  function selectDate(value: string) {
    if (value && value <= today && value !== date) onDate(value);
  }

  return (
    <section className="journal-paper journal-day" aria-label="按日期查看实验日志">
      <div className="journal-day-overview">
        <div className="journal-day-header">
          <div>
            <div className="journal-day-heading">
              <h2>{month}月{day}日</h2>
              {date === today && <Tag tone="blue" size="sm">今天</Tag>}
            </div>
            <div className="journal-day-date-label">{year}年 · {weekday}</div>
          </div>
          <div className="journal-day-date-tools" role="group" aria-label="切换日期">
            <ButtonGroup connected size="sm">
              <Button
                iconOnly variant="outline" aria-label="前一天"
                icon={<ChevronLeft size={16} aria-hidden="true" />}
                onClick={() => selectDate(shiftJournalDate(date, -1))}
              />
              <Button
                iconOnly variant="outline" aria-label="后一天" disabled={date >= today}
                icon={<ChevronRight size={16} aria-hidden="true" />}
                onClick={() => selectDate(shiftJournalDate(date, 1))}
              />
            </ButtonGroup>
            <DatePicker
              className="journal-day-date-picker" label="查看日期"
              value={date} max={today} clearable={false} onValueChange={selectDate} size="sm"
            />
            <Button size="sm" tone="accent" variant="ghost" onClick={() => selectDate(today)} disabled={date === today}>
              回今天
            </Button>
          </div>
        </div>

        {error && <Alert tone="error" title={error} action={
          <Button size="sm" onClick={() => setRetry(retry + 1)}>重试</Button>
        } />}
        {data ? (
          <div className="journal-day-stats">
            <div className="journal-day-stat-track">
              <div className="journal-day-stat-caption">
                <strong>填写情况</strong>
                <span><strong>{filled}</strong> / {students.length} 人</span>
              </div>
              <Progress
                value={students.length ? (filled / students.length) * 100 : 0}
                label="实验日志填写率" showInfo={false} size={6}
                color="#2563eb" trackColor="#dfe7f2"
              />
            </div>
            <div className="journal-day-stat-unfilled">
              <strong>{unfilled}</strong>
              <span>人未填写</span>
            </div>
          </div>
        ) : !error && <Spinner label="加载学生日志" />}
      </div>

      {data && <>
        <div className="journal-day-list-tools">
          <h3>学生日志</h3>
          <TagToggleGroup<DayFilter>
            aria-label="筛选填写状态" size="sm" selectionMode="single" selectAll={false}
            value={[filter]}
            options={[
              { value: "全部", label: "全部" },
              { value: "已填写", label: "已填写" },
              { value: "未填写", label: "未填写" },
            ]}
            onValueChange={([value]) => setFilter(value ?? "全部")}
          />
        </div>
        <div className="journal-day-grid journal-day-list-heading" aria-hidden="true">
          <span>学生</span><span>日志摘要</span><span>填写状态</span><span>最近保存</span><span>留言</span><span />
        </div>
        {visibleStudents.length ? (
          <ul aria-label="学生日志列表" className="journal-day-list">
            {visibleStudents.map((student) => {
              const entry = entries.get(student.id);
              const state = describeState(entry);
              const time = entry?.updatedAt ? journalTime.format(new Date(entry.updatedAt)) : null;
              const comments = entry?.commentCount ?? 0;
              return (
                <li className="journal-day-grid journal-day-row" key={student.id}>
                  <span className="journal-day-student">
                    <StudentProfileCard personId={student.id} name={student.name} showAvatar={false} />
                  </span>
                  <div className="journal-day-summary">{entry?.summary || <span className="journal-day-dim">—</span>}</div>
                  <div className="journal-day-state"><Tag size="sm" tone={stateTone[state]}>{state}</Tag></div>
                  <div className="journal-day-saved">
                    {time ? <time dateTime={entry?.updatedAt ?? undefined} aria-label={`最近保存 ${time}`}>{time}</time> : "—"}
                  </div>
                  <div className="journal-day-comments" aria-label={`${comments} 条留言`}>
                    <MessageCircle size={14} aria-hidden="true" /> {comments}
                  </div>
                  <Button
                    iconOnly size="sm" variant="ghost" className="journal-day-open"
                    aria-label={`打开${student.name}在${date}的日志详情`}
                    icon={<ArrowUpRight size={16} aria-hidden="true" />}
                    onClick={() => onOpen(student.id, date)}
                  />
                </li>
              );
            })}
          </ul>
        ) : <Empty title={students.length ? `当天没有${filter}的学生` : "暂无学生"} />}
      </>}
    </section>
  );
}
