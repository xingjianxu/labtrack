import { useEffect, useState, type MouseEvent } from "react";
import {
  Alert, Button, Checkbox, DataTable, Empty, Icon, Input, Link, PageLayout,
  Select, Spinner, Tag, Text, Toolbar, type DataTableColumn,
} from "@bixlab/mtone";
import { ChevronDown, ChevronRight } from "lucide-react";
import { navigate } from "../../lib/navigation";
import { journalHref } from "../journals/queries";
import { StudentProfileCard, useStudentDirectory } from "../people/StudentDirectory";
import { reportHref } from "../reports/queries";
import { statusLabels } from "../tasks/TaskFields";
import { AlertEvidence } from "./AlertEvidence";
import {
  useResearchBoard, useResearchBoardStudent, type BoardQuery, type BoardTask, type StudentRow,
} from "./queries";

export type BoardSearch = BoardQuery & { studentId?: string; position?: string };

const pageSizes = [10, 20, 50, 100];
const wide: DataTableColumn<StudentRow>["responsive"] = ["lg", "xl", "xxl"];
const rowId = (studentId: string) => `research-student-${studentId}`;
const taskHref = (task: BoardTask) => `/tasks/${task.taskId}`;

const columns: DataTableColumn<StudentRow>[] = [
  {
    key: "name",
    title: "姓名",
    render: (_, { studentId, name, enrollmentYear }) => (
      <div className="lt-row">
        <StudentProfileCard personId={studentId} name={name} fallback={<Link href={`/people/${studentId}`}>{name}</Link>} />
        {enrollmentYear !== null && <Text muted>{enrollmentYear} 级</Text>}
      </div>
    ),
  },
  {
    key: "thesis",
    title: "学位论文题目",
    responsive: wide,
    render: (_, row) => row.thesisTitle ?? <Text muted>尚未设置</Text>,
  },
  {
    key: "nextTask",
    title: "最近到期任务",
    responsive: wide,
    render: (_, { nextTask }) => nextTask ? (
      <div>
        <Link href={taskHref(nextTask)}>{nextTask.title}</Link>
        <div className="lt-row">
          <Text muted>{nextTask.dueDate ?? "未设截止日"}</Text>
          <Tag>{statusLabels[nextTask.status]}</Tag>
        </div>
      </div>
    ) : <Text muted>暂无需推进的任务</Text>,
  },
  {
    key: "lastJournal",
    title: "最近有效日志",
    responsive: wide,
    render: (_, row) => row.lastJournalDate ?? <Text muted>尚无有效日志</Text>,
  },
  {
    key: "lastWork",
    title: "上次工作汇报",
    responsive: wide,
    render: (_, row) => row.lastWorkDate ?? <Text muted>尚无工作汇报</Text>,
  },
  {
    key: "taskCounts",
    title: "任务事项",
    render: (_, { taskCounts }) => (
      <div className="lt-row">
        {taskCounts.pendingReview > 0 && <Tag tone="processing">待验收 {taskCounts.pendingReview} 项</Tag>}
        {taskCounts.deadlineChange > 0 && <Tag tone="warning">改期待审 {taskCounts.deadlineChange} 项</Tag>}
        {taskCounts.overdue > 0 && <Tag tone="error">超期 {taskCounts.overdue} 项</Tag>}
        {taskCounts.pendingReview + taskCounts.deadlineChange + taskCounts.overdue === 0 && <Text muted>暂无待处理事项</Text>}
      </div>
    ),
  },
];

function TaskItems({ tasks, showStatus = true }: { tasks: BoardTask[]; showStatus?: boolean }) {
  return (
    <ul className="lt-stack lt-stack--sm">
      {tasks.map((task) => (
        <li key={task.taskId} className="lt-row">
          <Link href={taskHref(task)}>{task.title}</Link>
          <Text muted>{task.dueDate ? `截止 ${task.dueDate}` : "未设截止日"}</Text>
          {showStatus && <Tag>{statusLabels[task.status]}</Tag>}
          {task.deadlineChangePending && <Tag tone="warning">改期待审</Tag>}
          {task.overdue && <Tag tone="error">超期</Tag>}
        </li>
      ))}
    </ul>
  );
}

function StudentDetails({ row }: { row: StudentRow }) {
  const { studentId } = row;
  const { data, error } = useResearchBoardStudent(studentId);
  return (
    <div className="lt-stack lt-stack--sm" data-board-student={studentId} id={`${rowId(studentId)}-details`}>
      {error && <Alert tone="error" title={error} />}
      {!error && !data && <Spinner label="加载学生科研记录" />}
      {data && (
        <>
          <dl className="lt-person-profile-fields">
            <dt><Text muted>学位论文题目</Text></dt>
            <dd>{row.thesisTitle ?? "尚未设置"}</dd>
            <dt><Text muted>最近有效日志</Text></dt>
            <dd>{data.sources.journal ? (
              <Link href={journalHref(studentId, data.sources.journal.date)}>{data.sources.journal.date}</Link>
            ) : "尚无有效日志"}</dd>
            <dt><Text muted>上次工作汇报</Text></dt>
            <dd>{data.sources.workPresentation ? (
              <Link href={`/presentations/${data.sources.workPresentation.presentationId}`}>{data.sources.workPresentation.date}</Link>
            ) : "尚无工作汇报"}</dd>
          </dl>
          <AlertEvidence studentId={studentId} />
          {data.otherTopicProgress.length > 0 && (
            <section className="lt-stack lt-stack--sm" aria-label="其他课题最近结论">
              <Text strong>其他课题最近结论</Text>
              <ul className="lt-stack lt-stack--sm">
                {data.otherTopicProgress.map((item) => (
                  <li key={item.topicId} className="lt-row">
                    <Link href={`/topics/${item.topicId}`}>{item.title}</Link>
                    <Link href={reportHref(studentId, item.reportWeekStart)}>{item.weekStart}</Link>
                    <Text>{item.conclusion}</Text>
                  </li>
                ))}
              </ul>
            </section>
          )}
          {data.tasks.length > 0 ? (
            <section className="lt-stack lt-stack--sm" aria-label="未结任务">
              <Text strong>未结任务</Text>
              <TaskItems tasks={data.tasks} />
            </section>
          ) : <Text muted>暂无需推进的任务</Text>}
          {data.pausedDeadlineChanges && (
            <section className="lt-stack lt-stack--sm" aria-label="暂缓任务的待审改期">
              <Text strong>暂缓任务的待审改期</Text>
              <TaskItems tasks={data.pausedDeadlineChanges} showStatus={false} />
            </section>
          )}
          {data.completedDeadlineChanges.length > 0 && (
            <section className="lt-stack lt-stack--sm" aria-label="已结任务的待审改期">
              <Text strong>已结任务的待审改期</Text>
              <TaskItems tasks={data.completedDeadlineChanges} showStatus={false} />
            </section>
          )}
        </>
      )}
    </div>
  );
}

export function AdvisorBoard({ search, changeSearch }: {
  search: BoardSearch;
  changeSearch: (search: BoardSearch, replace?: boolean) => void;
}) {
  const [searchText, setSearchText] = useState(search.name ?? "");
  const { snapshot, ensureLoaded } = useStudentDirectory();
  const { data, error } = useResearchBoard(search);
  const { advisorId, directionId, year, mine, studentId, position } = search;
  const offset = search.offset ?? 0;
  const limit = search.limit ?? 20;
  const page = Math.floor(offset / limit) + 1;
  const name = searchText.trim() || undefined;

  const years = new Set<number>();
  for (const person of snapshot.students.values()) {
    if (person.inGroup && person.enrollmentMonth) years.add(Number(person.enrollmentMonth.slice(0, 4)));
  }
  if (year !== undefined) years.add(year);

  useEffect(ensureLoaded, [ensureLoaded]);
  useEffect(() => setSearchText(search.name ?? ""), [search.name]);
  useEffect(() => {
    if (name === search.name) return;
    const timer = window.setTimeout(() => {
      changeSearch({ ...search, name, offset: undefined, studentId: undefined, position: undefined }, true);
    }, 150);
    return () => window.clearTimeout(timer);
  }, [name, search, changeSearch]);

  useEffect(() => {
    const target = position ?? studentId;
    if (data && target) document.getElementById(rowId(target))?.scrollIntoView({ block: "nearest" });
  }, [data, position, studentId]);

  useEffect(() => {
    if (data && offset > 0 && offset >= data.total) {
      const lastOffset = Math.max(0, Math.ceil(data.total / limit) - 1) * limit;
      changeSearch({ ...search, offset: lastOffset || undefined, studentId: undefined, position: undefined }, true);
    }
  }, [data, offset, limit, search, changeSearch]);

  function filter(patch: BoardQuery) {
    changeSearch({ ...search, name, ...patch, offset: undefined, studentId: undefined, position: undefined });
  }

  function saveReturnPosition(event: MouseEvent<HTMLDivElement>) {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
    if (!(event.target instanceof Element) || !event.target.closest("a[href]")) return;
    const student = event.target.closest<HTMLElement>("[data-board-student]")?.dataset.boardStudent;
    if (student && position !== student) {
      const url = new URL(window.location.href);
      url.searchParams.set("position", student);
      navigate(url.pathname + url.search + url.hash, { replace: true });
    }
  }

  const filtered = Boolean(name || advisorId || directionId || year || mine);
  return (
    <PageLayout title="科研工作台" bordered={false}>
      <div className="lt-stack" onClickCapture={saveReturnPosition}>
        {error && <Alert tone="error" title={error} />}
        {data && (
          <div className="lt-row" aria-live="polite">
            <Text strong>{data.total} 名在读学生</Text>
            <Text muted><span aria-hidden="true">· </span>{data.counts.people} 人有待办或超期事项，共 {data.counts.items} 项</Text>
          </div>
        )}
        <DataTable
          manual
          rowKey="studentId"
          dataSource={data?.rows ?? []}
          columns={columns}
          loading={{ spinning: !data && !error, tip: "加载科研工作台", delay: 150 }}
          empty={data ? <Empty title={filtered ? "没有符合筛选条件的学生" : "暂无在读学生"} /> : ""}
          onRow={(row) => ({ id: rowId(row.studentId), "data-board-student": row.studentId })}
          pagination={data && data.total > 0 ? {
            total: data.total,
            current: page,
            pageSize: limit,
            size: "sm",
            showSizeChanger: true,
            pageSizeOptions: pageSizes,
            onChange: (nextPage, nextLimit) => {
              if (nextLimit !== limit) {
                filter({ limit: nextLimit });
                return;
              }
              changeSearch({ ...search, offset: (nextPage - 1) * limit || undefined, studentId: undefined, position: undefined });
            },
          } : false}
          expandable={{
            expandedRowKeys: studentId ? [studentId] : [],
            expandedRowRender: (row, _index, _indent, expanded) => expanded ? <StudentDetails row={row} /> : null,
            onExpand: (expanded, row) => changeSearch({ ...search, studentId: expanded ? row.studentId : undefined, position: undefined }),
            expandIcon: ({ expanded, record, onExpand }) => (
              <Button
                type="button" variant="ghost" size="sm"
                icon={<Icon icon={expanded ? ChevronDown : ChevronRight} />}
                aria-label={`${expanded ? "收起" : "展开"} ${record.name}`}
                aria-expanded={expanded}
                aria-controls={expanded ? `${rowId(record.studentId)}-details` : undefined}
                onClick={(event) => onExpand(record, event)}
              />
            ),
          }}
          toolbar={(
            <Toolbar
              aria-label="学生筛选"
              search={(
                <Input.Search
                  aria-label="按姓名筛选" placeholder="按姓名筛选" value={searchText} maxLength={200}
                  onChange={(event) => setSearchText(event.target.value)}
                  onSearch={() => { if (name !== search.name) filter({}); }}
                  allowClear onClear={() => { setSearchText(""); filter({ name: undefined }); }}
                />
              )}
              start={(
                <>
                  <Select label="导师" placeholder="导师" clearable value={advisorId ?? null}
                    options={[...snapshot.advisorNames].map(([value, label]) => ({ value, label }))}
                    onValueChange={(value) => filter({ advisorId: value ?? undefined })} />
                  <Select label="研究方向" placeholder="研究方向" clearable searchable value={directionId ?? null}
                    options={[...snapshot.directionNames].map(([value, label]) => ({ value, label }))}
                    onValueChange={(value) => filter({ directionId: value ?? undefined })} />
                  <Select label="入学年份" placeholder="入学年份" clearable value={year?.toString() ?? null}
                    options={[...years].sort((left, right) => right - left).map((value) => ({ value: String(value), label: String(value) }))}
                    onValueChange={(value) => filter({ year: value ? Number(value) : undefined })} />
                  <Checkbox label="我指导的学生" checked={mine === true}
                    onCheckedChange={(checked) => filter({ mine: checked || undefined })} />
                </>
              )}
              end={filtered && (
                <Button type="button" variant="ghost" onClick={() => { setSearchText(""); changeSearch({ limit: search.limit }); }}>
                  重置
                </Button>
              )}
            />
          )}
        />
      </div>
    </PageLayout>
  );
}
