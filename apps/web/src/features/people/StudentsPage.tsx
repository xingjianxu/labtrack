import { PageLink as Link } from "../../lib/page-link";
import * as React from "react";
import {
  Alert,
  Button,
  DataTable,
  Empty,
  PageLayout,
  Select,
  Toolbar,
  type DataTableColumn,
  useToast,
} from "@bixlab/mtone";
import {
  DEGREE_LABELS,
  errorMessage,
  type DegreeName,
  type PersonView,
} from "../../lib/api";
import { useSession } from "../auth/session";
import { DEGREES, PersonEditorDialog } from "./PersonEditorDialog";
import { PersonProfileCard } from "./PersonProfileCard";
import { useStudentDirectory } from "./StudentDirectory";
import { listDirections, listPeople, type Direction, type PeopleQuery } from "./queries";

type StudentSelectFilters = Omit<PeopleQuery, "kind" | "name">;

const DEFAULT_FILTERS: StudentSelectFilters = { inGroup: true };
const ALL_YEARS = "all";
const DEGREE_ORDER = new Map(DEGREES.map(({ value }, index) => [value, index]));
const NAME_ORDER = new Intl.Collator("zh-CN");
const SEARCH_DEBOUNCE_MS = 150;

function enrollmentYear(person: PersonView) {
  return person.enrollmentMonth?.slice(0, 4);
}

function compareAdvisorNames(left?: string, right?: string) {
  if (left === undefined) return right === undefined ? 0 : 1;
  if (right === undefined) return -1;
  return NAME_ORDER.compare(left, right);
}

function isDefaultFilters(value: StudentSelectFilters, name?: string) {
  return (
    value.inGroup === true &&
    !name &&
    !value.advisorId &&
    !value.directionId &&
    !value.degree
  );
}

export function StudentsPage() {
  const { session } = useSession();
  const { invalidate: invalidateStudentDirectory } = useStudentDirectory();
  const toast = useToast();
  const actor = session?.effective;
  const canManageGroup = actor?.kind === "advisor" || Boolean(actor?.roles.includes("admin"));

  const [students, setStudents] = React.useState<PersonView[]>([]);
  const [filters, setFilters] = React.useState<StudentSelectFilters>(DEFAULT_FILTERS);
  const [year, setYear] = React.useState(ALL_YEARS);
  const [searchText, setSearchText] = React.useState("");
  const [committedName, setCommittedName] = React.useState<string | undefined>(undefined);
  const [page, setPage] = React.useState(1);
  const [reloadCount, reloadStudents] = React.useReducer((count: number) => count + 1, 0);
  const [advisors, setAdvisors] = React.useState<PersonView[]>([]);
  const [directions, setDirections] = React.useState<Direction[]>([]);
  const [filterError, setFilterError] = React.useState<string>();
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState<string | null>(null);
  const [createOpen, setCreateOpen] = React.useState(false);

  React.useEffect(() => {
    const trimmed = searchText.trim() || undefined;
    if (trimmed === committedName) return;
    if (trimmed === undefined) {
      setPage(1);
      setCommittedName(undefined);
      return;
    }
    const timer = window.setTimeout(() => {
      setPage(1);
      setCommittedName(trimmed);
    }, SEARCH_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [searchText, committedName]);

  React.useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;

    async function loadStudents() {
      setLoading(true);
      setError(null);
      try {
        const res = await listPeople({
          query: { ...filters, name: committedName, kind: "student" },
          signal,
        });
        if (signal.aborted) return;
        if (res.data) setStudents(res.data);
        else {
          setStudents([]);
          setError(errorMessage(res.error, "无法读取学生列表"));
        }
      } catch {
        if (!signal.aborted) {
          setStudents([]);
          setError("无法读取学生列表");
        }
      } finally {
        if (!signal.aborted) setLoading(false);
      }
    }

    void loadStudents();
    return () => controller.abort();
  }, [filters, committedName, reloadCount]);

  React.useEffect(() => {
    const controller = new AbortController();
    void Promise.all([
      listPeople({ query: { kind: "advisor" }, signal: controller.signal }),
      listDirections({ signal: controller.signal }),
    ]).then(([peopleResponse, directionsResponse]) => {
      if (controller.signal.aborted) return;
      if (peopleResponse.data) setAdvisors(peopleResponse.data);
      if (directionsResponse.data) setDirections(directionsResponse.data);
      if (!peopleResponse.data || !directionsResponse.data) {
        setFilterError(errorMessage(peopleResponse.error ?? directionsResponse.error, "无法读取导师或研究方向"));
      }
    }).catch(() => {
      if (!controller.signal.aborted) setFilterError("无法读取导师或研究方向");
    });
    return () => controller.abort();
  }, []);

  const advisorNames = new Map(advisors.map(({ id, name }) => [id, name]));
  const directionNames = new Map(directions.map(({ id, name }) => [id, name]));
  const isDefaultQuery = year === ALL_YEARS && isDefaultFilters(filters, committedName);
  const showReset = !isDefaultFilters(filters, searchText) || !isDefaultQuery;

  const years = new Set(students.map(enrollmentYear).filter((value) => value !== undefined));
  if (year !== ALL_YEARS) years.add(year);
  const yearOptions = [
    { value: ALL_YEARS, label: "全部年份" },
    ...[...years].sort((left, right) => Number(right) - Number(left))
      .map((value) => ({ value, label: value })),
  ];

  function degreePosition(person: PersonView) {
    return (person.degree && DEGREE_ORDER.get(person.degree)) ?? DEGREE_ORDER.size;
  }

  // DataTable's stable year sort preserves this order within each cohort.
  const rows = students.filter((person) => year === ALL_YEARS || enrollmentYear(person) === year)
    .sort((left, right) =>
      compareAdvisorNames(
        advisorNames.get(left.advisorId ?? ""),
        advisorNames.get(right.advisorId ?? ""),
      ) ||
      degreePosition(left) - degreePosition(right) ||
      NAME_ORDER.compare(left.name, right.name),
    );

  function commitNameNow() {
    const trimmed = searchText.trim() || undefined;
    if (trimmed !== committedName) {
      setPage(1);
      setCommittedName(trimmed);
    }
  }

  function updateFilter<K extends keyof StudentSelectFilters>(
    key: K,
    value: StudentSelectFilters[K],
  ) {
    commitNameNow();
    setPage(1);
    setFilters((prior) => ({ ...prior, [key]: value }));
  }

  function resetFilters() {
    setSearchText("");
    setCommittedName(undefined);
    setFilters(DEFAULT_FILTERS);
    setYear(ALL_YEARS);
    setPage(1);
  }

  const columns: DataTableColumn<PersonView>[] = [
    {
      key: "name",
      title: "姓名",
      render: (_, person) => (
        <PersonProfileCard
          person={person}
          variant="student-roster"
          advisorName={person.advisorId ? advisorNames.get(person.advisorId) : undefined}
          directionName={person.directionId ? directionNames.get(person.directionId) : undefined}
        />
      ),
    },
    {
      key: "advisor",
      title: "导师",
      render: (_, person) => (person.advisorId && advisorNames.get(person.advisorId)) || "—",
    },
    {
      key: "direction",
      title: "研究方向",
      render: (_, person) => {
        const name = person.directionId && directionNames.get(person.directionId);
        return name ? <Link href={`/directions/${person.directionId}`}>{name}</Link> : "—";
      },
    },
    {
      key: "degree",
      title: "学位",
      render: (_, person) => (person.degree ? DEGREE_LABELS[person.degree] : "—"),
    },
    {
      key: "enrollmentYear",
      title: "入学年份",
      defaultSortOrder: "descend",
      sortDirections: ["descend", "ascend", "descend"],
      sorter: (left, right, order) => {
        const leftYear = enrollmentYear(left);
        const rightYear = enrollmentYear(right);
        if (leftYear === rightYear) return 0;
        const missingYear = order === "descend" ? -Infinity : Infinity;
        return Number(leftYear ?? missingYear) - Number(rightYear ?? missingYear);
      },
      render: (_, person) => enrollmentYear(person) ?? "—",
    },
  ];

  return (
    <PageLayout
      title="学生名册"
      bordered={false}
      actions={canManageGroup && (
        <Button variant="solid" tone="accent" onClick={() => setCreateOpen(true)}>
          新建学生
        </Button>
      )}
    >
      <div className="lt-stack">
        {filterError && <Alert tone="error" title={filterError} />}
        {error && <Alert tone="error" title={error} />}
        <DataTable
          rowKey="id"
          dataSource={rows}
          columns={columns}
          search={{ value: searchText, onChange: setSearchText }}
          scroll={{ x: "max-content" }}
          loading={{ spinning: loading, tip: "加载学生", delay: 150 }}
          empty={loading || error ? "" : <Empty title={isDefaultQuery ? "暂无在读学生" : "没有符合筛选条件的学生"} />}
          pagination={{
            current: page,
            showSizeChanger: true,
            disabled: loading,
          }}
          onTableChange={({ current = 1 }, _filters, _sorter, { action }) => {
            if (action === "paginate" || action === "sort") setPage(current);
          }}
          toolbar={
            <Toolbar
              aria-label="学生筛选"
              search={
                <div
                  onKeyDown={(event) => {
                    if (
                      event.target instanceof HTMLInputElement &&
                      event.key === "Enter" &&
                      !event.nativeEvent.isComposing
                    ) {
                      commitNameNow();
                    }
                  }}
                >
                  <DataTable.Search label="按姓名筛选" placeholder="按姓名筛选" />
                </div>
              }
              start={
                <>
                  <Select
                    label="在读状态"
                    placeholder="全部状态"
                    clearable
                    options={[
                      { value: "true", label: "在读" },
                      { value: "false", label: "已毕业 / 离组" },
                    ]}
                    value={filters.inGroup === undefined ? null : String(filters.inGroup)}
                    onValueChange={(value) => updateFilter("inGroup", value === null ? undefined : value === "true")}
                  />
                  <Select
                    label="入学年份"
                    options={yearOptions}
                    value={year}
                    onValueChange={(value) => {
                      commitNameNow();
                      setPage(1);
                      setYear(value ?? ALL_YEARS);
                    }}
                  />
                  <Select
                    label="导师"
                    placeholder="导师"
                    clearable
                    options={advisors.map(({ id, name }) => ({ value: id, label: name }))}
                    value={filters.advisorId ?? null}
                    onValueChange={(value) => updateFilter("advisorId", value ?? undefined)}
                  />
                  <Select
                    label="研究方向"
                    placeholder="研究方向"
                    clearable
                    searchable
                    options={directions.map(({ id, name }) => ({ value: id, label: name }))}
                    value={filters.directionId ?? null}
                    onValueChange={(value) => updateFilter("directionId", value ?? undefined)}
                  />
                  <Select
                    label="学位"
                    placeholder="学位"
                    options={DEGREES}
                    clearable
                    value={filters.degree ?? null}
                    onValueChange={(value) => updateFilter("degree", (value ?? undefined) as DegreeName | undefined)}
                  />
                </>
              }
              end={
                showReset ? (
                  <Button type="button" variant="ghost" onClick={resetFilters}>
                    重置
                  </Button>
                ) : undefined
              }
            />
          }
        />
      </div>

      {createOpen && (
        <PersonEditorDialog
          canManageGroup={canManageGroup}
          fixedKind="student"
          onClose={() => setCreateOpen(false)}
          onSaved={() => {
            setCreateOpen(false);
            toast.success({ title: "学生档案已创建" });
            invalidateStudentDirectory();
            reloadStudents();
          }}
        />
      )}
    </PageLayout>
  );
}
