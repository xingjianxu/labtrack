import { useEffect, useState } from "react";
import { Alert, Button, DatePicker, Dialog, Empty, Input, Pagination, Select, Spinner } from "@bixlab/mtone";
import { Search } from "lucide-react";
import { StudentProfileCard } from "../people/StudentDirectory";
import { useJournalList, type JournalStudent } from "./queries";

const searchPageSize = 20;

function SearchSnippet({ summary, query }: { summary: string; query: string }) {
  const index = query ? summary.toLocaleLowerCase().indexOf(query.toLocaleLowerCase()) : -1;
  if (index < 0) return <>{summary || "暂无正文"}</>;
  const end = index + query.length;
  return <>{summary.slice(0, index)}<mark>{summary.slice(index, end)}</mark>{summary.slice(end)}</>;
}

export function JournalLookup({ kind, today, students, studentId, advisor, refresh, onOpen, onClose }: {
  kind: "search" | "pending";
  today: string;
  students: JournalStudent[];
  studentId?: string;
  advisor: boolean;
  refresh: number;
  onOpen: (studentId: string, date: string) => void;
  onClose: () => void;
}) {
  const pending = kind === "pending";
  const [query, setQuery] = useState("");
  const [term, setTerm] = useState("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [person, setPerson] = useState(studentId);
  const [page, setPage] = useState(1);
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    const timer = window.setTimeout(() => {
      setTerm(query.trim());
      setPage(1);
    }, 250);
    return () => window.clearTimeout(timer);
  }, [query]);

  const { data, error } = useJournalList({
    studentId: pending ? undefined : person,
    from: from || undefined,
    to: to || undefined,
    q: term || undefined,
    pending: pending || undefined,
    offset: (page - 1) * searchPageSize,
    limit: searchPageSize,
  }, refresh + retry);
  const names = new Map(students.map(({ id, name }) => [id, name]));

  return (
    <Dialog open title={pending ? "修改审批" : "搜索日志"} className="journal-dialog"
      onOpenChange={(open) => { if (!open) onClose(); }}>
      <div className="lt-stack">
        {!pending && <>
          <Input autoFocus aria-label="搜索日志正文" placeholder="搜索日志正文"
            prefix={<Search size={16} aria-hidden="true" />} maxLength={200} value={query}
            onChange={(event) => setQuery(event.target.value)} />
          <div className="journal-search-fields">
            {advisor && <Select label="学生筛选" placeholder="全部学生" searchable
              value={person ?? null}
              options={students.map(({ id, name }) => ({ value: id, label: name }))}
              onValueChange={(value) => { setPerson(value ?? undefined); setPage(1); }} />}
            <DatePicker label="起始日期" placeholder="起始日期" max={to || today}
              value={from} onValueChange={(value) => { setFrom(value); setPage(1); }} />
            <DatePicker label="结束日期" placeholder="结束日期" min={from || undefined} max={today}
              value={to} onValueChange={(value) => { setTo(value); setPage(1); }} />
          </div>
        </>}
        {error && <Alert tone="error" title={error} action={
          <Button size="sm" onClick={() => setRetry(retry + 1)}>重试</Button>
        } />}
        {!data && !error && <Spinner label={pending ? "加载修改申请" : "搜索实验日志"} />}
        {data?.items.length === 0 && <Empty title={pending ? "暂无待审批申请" : "未找到日志"} />}
        {data && data.items.length > 0 && <ul className="journal-lookup-results">
          {data.items.map((entry) => (
            <li key={entry.studentId + entry.date}>
              <div className="lt-row lt-row--between">
                <div className="lt-row">
                  <time dateTime={entry.date}>
                    <Button variant="ghost" size="sm" onClick={() => onOpen(entry.studentId, entry.date)}>
                      {entry.date}
                    </Button>
                  </time>
                  {advisor && names.has(entry.studentId) && <StudentProfileCard
                    personId={entry.studentId} name={names.get(entry.studentId)!} showAvatar={false}
                  />}
                </div>
                {pending && <Button variant="outline" size="sm" onClick={() => onOpen(entry.studentId, entry.date)}>
                  查看日志
                </Button>}
              </div>
              {!pending && <p className="journal-result-summary"><SearchSnippet summary={entry.summary} query={term} /></p>}
            </li>
          ))}
        </ul>}
        {data && data.total > searchPageSize && <Pagination
          total={data.total} pageSize={searchPageSize} page={page} onPageChange={setPage} size="sm"
        />}
      </div>
    </Dialog>
  );
}
