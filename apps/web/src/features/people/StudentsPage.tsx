import * as React from "react";
import { Columns3 } from "lucide-react";
import {
  Alert,
  Button,
  DataTable,
  Empty,
  Form,
  Icon,
  Input,
  Link,
  PageLayout,
  Popover,
  Select,
  Tag,
  Toolbar,
  type DataTableColumn,
  type MenuEntry,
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
import { listDirections, listPeople, type Direction, type PeopleQuery } from "./queries";

type StudentFilters = Omit<PeopleQuery, "kind">;
type ColumnKey =
  | "name"
  | "advisor"
  | "direction"
  | "degree"
  | "enrollmentYear"
  | "status"
  | "studentNumber"
  | "email"
  | "phone"
  | "homeAddress";

const DEFAULT_FILTERS: StudentFilters = { inGroup: true };
const DEFAULT_VISIBLE_COLUMNS: ColumnKey[] = [
  "name",
  "advisor",
  "direction",
  "degree",
  "enrollmentYear",
];

function isDefaultFilters(value: StudentFilters) {
  return (
    value.inGroup === true &&
    !value.name &&
    !value.advisorId &&
    !value.directionId &&
    !value.degree
  );
}

export function StudentsPage() {
  const { session } = useSession();
  const toast = useToast();
  const actor = session?.effective;
  const canManageGroup = actor?.kind === "advisor" || Boolean(actor?.roles.includes("admin"));

  const [students, setStudents] = React.useState<PersonView[]>([]);
  const [filters, setFilters] = React.useState<StudentFilters>(DEFAULT_FILTERS);
  const [query, setQuery] = React.useState<StudentFilters>(DEFAULT_FILTERS);
  const [page, setPage] = React.useState(1);
  const [reloadCount, reloadStudents] = React.useReducer((count: number) => count + 1, 0);
  const [advisors, setAdvisors] = React.useState<PersonView[]>([]);
  const [directions, setDirections] = React.useState<Direction[]>([]);
  const [filterError, setFilterError] = React.useState<string>();
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState<string | null>(null);
  const [visibleColumns, setVisibleColumns] = React.useState<ColumnKey[]>(DEFAULT_VISIBLE_COLUMNS);
  const [createOpen, setCreateOpen] = React.useState(false);

  React.useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;

    async function loadStudents() {
      setLoading(true);
      setError(null);
      try {
        const res = await listPeople({ query: { ...query, kind: "student" }, signal });
        if (signal.aborted) return;
        if (res.data) setStudents(res.data);
        else setError(errorMessage(res.error, "无法读取学生列表"));
      } catch {
        if (!signal.aborted) setError("无法读取学生列表");
      } finally {
        if (!signal.aborted) setLoading(false);
      }
    }

    void loadStudents();
    return () => controller.abort();
  }, [query, reloadCount]);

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
  const hasPrivateFields = students.some((person) => person.private !== undefined);
  const showReset = !isDefaultFilters(query) || !isDefaultFilters(filters);

  function filter<K extends keyof StudentFilters>(key: K, value: StudentFilters[K]) {
    setFilters((prior) => ({ ...prior, [key]: value }));
  }

  function applyFilters(next: StudentFilters) {
    setLoading(true);
    setPage(1);
    setQuery(next);
  }

  function resetFilters() {
    setFilters(DEFAULT_FILTERS);
    applyFilters(DEFAULT_FILTERS);
  }

  function toggleColumn(key: ColumnKey, checked: boolean) {
    setVisibleColumns((prior) => {
      if (checked) return prior.includes(key) ? prior : [...prior, key];
      return prior.filter((item) => item !== key);
    });
  }

  const allColumns: Array<DataTableColumn<PersonView> & { key: ColumnKey; label: string; locked?: boolean }> = [
    {
      key: "name",
      label: "姓名",
      title: "姓名",
      locked: true,
      render: (_, person) => <Link href={`/people/${person.id}`}>{person.name}</Link>,
    },
    {
      key: "advisor",
      label: "导师",
      title: "导师",
      render: (_, person) => (person.advisorId && advisorNames.get(person.advisorId)) || "—",
    },
    {
      key: "direction",
      label: "研究方向",
      title: "研究方向",
      render: (_, person) => {
        const name = person.directionId && directionNames.get(person.directionId);
        return name ? <Link href={`/directions/${person.directionId}`}>{name}</Link> : "—";
      },
    },
    {
      key: "degree",
      label: "学位",
      title: "学位",
      render: (_, person) => (person.degree ? DEGREE_LABELS[person.degree] : "—"),
    },
    {
      key: "enrollmentYear",
      label: "入学年份",
      title: "入学年份",
      render: (_, person) => (person.enrollmentMonth ? person.enrollmentMonth.slice(0, 4) : "—"),
    },
    {
      key: "status",
      label: "状态",
      title: "状态",
      render: (_, person) => (
        <Tag tone={person.inGroup ? "success" : "neutral"}>
          {person.inGroup ? "在读" : person.departure?.kind === "graduated" ? "已毕业" : "已离组"}
        </Tag>
      ),
    },
    ...(hasPrivateFields
      ? [
          {
            key: "studentNumber" as const,
            label: "学号",
            title: "学号",
            render: (_: unknown, person: PersonView) => person.private?.studentNumber ?? "—",
          },
          {
            key: "email" as const,
            label: "登录邮箱",
            title: "登录邮箱",
            render: (_: unknown, person: PersonView) => person.private?.loginEmail ?? "—",
          },
          {
            key: "phone" as const,
            label: "手机号",
            title: "手机号",
            render: (_: unknown, person: PersonView) => person.private?.phone ?? "—",
          },
          {
            key: "homeAddress" as const,
            label: "家庭住址",
            title: "家庭住址",
            render: (_: unknown, person: PersonView) => person.private?.homeAddress ?? "—",
          },
        ]
      : []),
  ];

  const columns: DataTableColumn<PersonView>[] = allColumns.filter((column) =>
    visibleColumns.includes(column.key),
  );

  const columnMenuItems: MenuEntry[] = allColumns.map((column) => ({
    type: "checkbox",
    key: column.key,
    label: column.label,
    checked: visibleColumns.includes(column.key),
    disabled: column.locked,
    closeOnClick: false,
    onCheckedChange: (checked) => toggleColumn(column.key, checked),
  }));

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
          dataSource={loading || error ? [] : students}
          columns={columns}
          scroll={{ x: "max-content" }}
          loading={{ spinning: loading, tip: "加载学生" }}
          empty={loading || error ? "" : <Empty title={isDefaultFilters(query) ? "暂无在读学生" : "没有符合筛选条件的学生"} />}
          pagination={{
            current: page,
            showSizeChanger: true,
            pageSizeOptions: [10, 20, 50, 100],
            onPageChange: setPage,
            disabled: loading,
          }}
          toolbar={
            <Form onSubmit={(event) => {
              event.preventDefault();
              applyFilters({ ...filters, name: filters.name?.trim() || undefined });
            }}>
              <Toolbar
                aria-label="学生筛选"
                search={
                  <Input
                    aria-label="按姓名筛选"
                    placeholder="按姓名筛选"
                    value={filters.name ?? ""}
                    onChange={(event) => filter("name", event.target.value)}
                  />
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
                      onValueChange={(value) => filter("inGroup", value === null ? undefined : value === "true")}
                    />
                    <Select
                      label="导师"
                      placeholder="导师"
                      clearable
                      searchable
                      options={advisors.map(({ id, name }) => ({ value: id, label: `${name} · ${id.slice(0, 8)}` }))}
                      value={filters.advisorId ?? null}
                      onValueChange={(value) => filter("advisorId", value ?? undefined)}
                    />
                    <Select
                      label="研究方向"
                      placeholder="研究方向"
                      clearable
                      searchable
                      options={directions.map(({ id, name }) => ({ value: id, label: name }))}
                      value={filters.directionId ?? null}
                      onValueChange={(value) => filter("directionId", value ?? undefined)}
                    />
                    <Select
                      label="学位"
                      placeholder="学位"
                      options={DEGREES}
                      clearable
                      value={filters.degree ?? null}
                      onValueChange={(value) => filter("degree", (value ?? undefined) as DegreeName | undefined)}
                    />
                  </>
                }
                end={
                  <>
                    <Popover.Menu
                      align="end"
                      label="显示列"
                      trigger={
                        <Button type="button" variant="outline" leftSection={<Icon icon={Columns3} />}>
                          显示列
                        </Button>
                      }
                      items={columnMenuItems}
                    />
                    {showReset && <Button type="button" variant="ghost" onClick={resetFilters}>重置</Button>}
                    <Button type="submit" variant="solid" tone="accent">筛选</Button>
                  </>
                }
              />
            </Form>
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
            reloadStudents();
          }}
        />
      )}
    </PageLayout>
  );
}
