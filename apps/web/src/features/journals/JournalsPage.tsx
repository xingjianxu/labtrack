import { useCallback, useEffect, useState } from "react";
import { Alert, Button, ButtonGroup, PageLayout, Spinner } from "@bixlab/mtone";
import { CalendarDays, ClipboardCheck, Search } from "lucide-react";
import { navigate } from "../../lib/navigation";
import { useSession } from "../auth/session";
import { JournalDay } from "./JournalDay";
import { JournalDocument } from "./JournalDocument";
import { JournalLookup } from "./JournalLookup";
import { JournalNavigator } from "./JournalNavigator";
import { journalHref, shiftJournalDate, useJournalList, type JournalDetail, type JournalSummary } from "./queries";
import "./journals.css";

export function JournalsPage({ studentId: requestedStudent, date: requestedDate }: {
  studentId?: string;
  date?: string;
}) {
  const { session } = useSession();
  const advisor = session?.effective.kind === "advisor";
  const actorId = session?.effective.personId ?? "";
  const [refresh, setRefresh] = useState(0);
  const [detailReload, setDetailReload] = useState(0);
  const [initialToday, setInitialToday] = useState<string>();
  const [lookup, setLookup] = useState<"search" | "pending">();
  const [showNavigation, setShowNavigation] = useState(false);
  const [localOverviews, setLocalOverviews] = useState(new Map<string, JournalSummary>());
  const changed = useCallback(() => {
    setLocalOverviews(new Map());
    setRefresh((value) => value + 1);
  }, []);
  const documentChanged = useCallback((detail?: JournalDetail) => {
    if (detail) {
      const { studentId, date, filled, summary, updatedAt, commentCount, state, editableUntil } = detail;
      setLocalOverviews((previous) => new Map(previous).set(studentId + ":" + date,
        { studentId, date, filled, summary, updatedAt, commentCount, state, editableUntil }));
    } else {
      changed();
    }
  }, [changed]);
  const { data, error } = useJournalList({ limit: 1 }, refresh);
  const byDate = advisor && !requestedStudent;
  const today = data?.today;
  const date = requestedDate ?? (byDate ? today : initialToday ?? today);
  const studentId = advisor ? requestedStudent : requestedStudent ?? actorId;
  const student = data?.students.find((student) => student.id === studentId);
  const firstStudent = data?.students.find((student) => student.inGroup) ?? data?.students[0];

  useEffect(() => {
    if (!today) return;
    setInitialToday((previous) => previous ?? today);
    const nextDay = shiftJournalDate(today, 1);
    const delay = Date.parse(nextDay + "T00:00:00+08:00") - Date.now();
    const timer = window.setTimeout(changed, Math.max(1000, delay + 300));
    window.addEventListener("focus", changed);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("focus", changed);
    };
  }, [changed, today]);

  useEffect(() => {
    setShowNavigation(false);
  }, [date, studentId]);

  function selectDate(value: string) {
    navigate("/journals?" + new URLSearchParams({ date: value }));
  }

  function openJournal(id: string, value: string) {
    setLookup(undefined);
    if (id === studentId && value === date && !byDate) {
      setDetailReload((version) => version + 1);
    } else {
      navigate(journalHref(id, value));
    }
  }

  return (
    <PageLayout title={advisor ? "实验日志" : "我的日志"} bordered={false} className="journal-page" actions={
      <div className="lt-row journal-page-actions">
        {advisor && <>
          <ButtonGroup connected size="sm" aria-label="日志视图">
            <Button size="sm" variant={byDate ? "solid" : "outline"} aria-pressed={byDate}
              onClick={() => { if (!byDate && date) selectDate(date); }}>按日期</Button>
            <Button size="sm" variant={byDate ? "outline" : "solid"} aria-pressed={!byDate}
              disabled={!firstStudent} onClick={() => { if (byDate && firstStudent && date) openJournal(firstStudent.id, date); }}>
              按学生
            </Button>
          </ButtonGroup>
          <Button size="sm" variant="outline" icon={<ClipboardCheck size={16} aria-hidden="true" />}
            disabled={!data} onClick={() => setLookup("pending")}>修改审批</Button>
        </>}
        {!byDate && student && date && <Button
          className="journal-mobile-navigation" size="sm" variant="outline"
          aria-expanded={showNavigation} aria-controls="journal-navigation"
          icon={<CalendarDays size={16} aria-hidden="true" />} onClick={() => setShowNavigation(!showNavigation)}
        >{advisor ? "学生与日期" : "日历"}</Button>}
        <Button size="sm" variant="outline" icon={<Search size={16} aria-hidden="true" />}
          disabled={!data} onClick={() => setLookup("search")}>搜索日志</Button>
      </div>
    }>
      <div className="lt-stack">
        {error && <Alert tone="error" title={error} action={<Button size="sm" onClick={changed}>重试</Button>} />}
        {!data && !error && <Spinner label="加载实验日志" />}
        {today && date && date > today && <Alert tone="error" title="日期不能晚于今天" action={
          <Button size="sm" onClick={() => {
            if (studentId) openJournal(studentId, today);
            else selectDate(today);
          }}>回今天</Button>
        } />}
        {today && date && date <= today && (byDate ? (
          <JournalDay key={date} date={date} today={today} refresh={refresh} onOpen={openJournal} onDate={selectDate} />
        ) : studentId && (
          <div className={student ? `journal-layout${showNavigation ? " journal-layout--expanded" : ""}` : undefined}>
            {student && <div id="journal-navigation" className="journal-layout-navigation">
              <JournalNavigator
                date={date} today={today} studentId={studentId} onOpen={openJournal}
                students={advisor ? data.students : undefined} refresh={refresh} localOverviews={localOverviews}
              />
            </div>}
            <JournalDocument
              key={studentId + ":" + date} target={{ studentId, date }}
              studentName={student?.name} actorId={actorId} advisor={advisor} reload={detailReload}
              onDate={(value) => openJournal(studentId, value)} onChanged={documentChanged}
            />
          </div>
        ))}
      </div>
      {lookup && data && (
        <JournalLookup key={lookup} kind={lookup} today={data.today} students={data.students}
          studentId={advisor ? student?.id : actorId} advisor={advisor} refresh={refresh}
          onClose={() => setLookup(undefined)} onOpen={openJournal} />
      )}
    </PageLayout>
  );
}
