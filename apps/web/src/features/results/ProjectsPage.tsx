import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Alert, Button, Card, DataList, Empty, InlineList, Input, PageLayout,
  PropertyItem, PropertyList, Select, Spinner, Table, Text, Toolbar,
} from "@bixlab/mtone";
import { PageLink as Link } from "../../lib/page-link";
import { errorMessage } from "../../lib/api";
import { useSession } from "../auth/session";
import { AdvisorStudentSelect } from "../people/AdvisorStudentSelect";
import { StudentProfileCard } from "../people/StudentDirectory";
import { ResultTopics } from "../topics/TopicResults";
import { navigate } from "../../lib/navigation";
import { canManageResults } from "./access";
import { ProjectDialog } from "./ProjectDialog";
import { ResultMaterials } from "./ResultMaterials";
import { projectPurposes } from "./material-purposes";
import { useDetailBreadcrumb } from "../../layout/breadcrumbs";
import {
  getProject, LEDGER_PAGE_SIZE, ledgerWindow, listProjects, listProjectStartYears,
  type Project, type ProjectDetail, type ProjectQuery,
} from "./queries";
import { useLedgerLocation, useLedgerPageBounds } from "./ledger-location";

const SEARCH_DEBOUNCE_MS = 150;
const SEARCH_LENGTH_LIMIT = 200;

function useProjectList(filters: ProjectQuery) {
  const [result, setResult] = useState<{
    filters: ProjectQuery; projects?: Project[]; total?: number; error?: string;
  }>();

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    void listProjects({ ...filters, signal }).then((response) => {
      if (signal.aborted) return;
      if (response.data) setResult({
        filters, projects: response.data,
        total: Number(response.response.headers.get("X-Total-Count") ?? response.data.length),
      });
      else setResult({ filters, error: errorMessage(response.error, "无法读取项目台账") });
    }).catch(() => {
      if (!signal.aborted) setResult({ filters, error: "无法读取项目台账" });
    });
    return () => controller.abort();
  }, [filters]);

  return result?.filters === filters ? result : undefined;
}

export function ProjectsPage() {
  const { session } = useSession();
  const { filters: locationFilters, page, change, setPage } = useLedgerLocation();
  const q = locationFilters.get("q") ?? undefined;
  const fundingSource = locationFilters.get("fundingSource") ?? undefined;
  const leaderId = locationFilters.get("leaderId");
  const years = locationFilters.get("startYears") ?? undefined;
  const startYears = useMemo(() => years?.split(",") ?? [], [years]);
  const [search, setSearch] = useState(q ?? "");
  const [fundingSearch, setFundingSearch] = useState(fundingSource ?? "");
  const [yearOptions, setYearOptions] = useState<{ value: string; label: string }[]>();
  const [yearError, setYearError] = useState("");
  const [yearLoadAttempt, setYearLoadAttempt] = useState(0);
  const [creating, setCreating] = useState(false);

  const filters = useMemo<ProjectQuery>(() => ({
    q, fundingSource,
    ...ledgerWindow(page),
    leaderId: leaderId ?? undefined,
    startYears: years,
  }), [q, fundingSource, leaderId, years, page]);
  const hasFilters = Boolean(filters.q || filters.leaderId || filters.fundingSource || filters.startYears);
  const current = useProjectList(filters);
  useLedgerPageBounds(page, current?.total, setPage);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    setYearError("");
    void listProjectStartYears(signal).then(({ data, error }) => {
      if (signal.aborted) return;
      if (data) setYearOptions(data.map((year) => ({ value: year, label: `${year}年` })));
      else setYearError(errorMessage(error, "无法读取立项年份"));
    }).catch(() => {
      if (!signal.aborted) setYearError("无法读取立项年份");
    });
    return () => controller.abort();
  }, [yearLoadAttempt]);

  useEffect(() => {
    const nextQuery = search.trim() || undefined;
    const nextSource = fundingSearch.trim() || undefined;
    if (nextQuery === q && nextSource === fundingSource) return;
    const commitSearch = () => change({ q: nextQuery, fundingSource: nextSource });
    if ((!nextQuery && q) || (!nextSource && fundingSource)) {
      commitSearch();
      return;
    }
    const timer = window.setTimeout(commitSearch, SEARCH_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [search, fundingSearch, q, fundingSource, change]);

  return (
    <PageLayout title="项目台账" bordered={false}>
      <DataList
        className="lt-project-list"
        items={current?.projects ?? []}
        getKey={(project) => project.id}
        getLabel={(project) => project.title}
        loading={!current}
        empty={current?.error ? (
          <Alert title={current.error} tone="error" />
        ) : (
          <Empty title={hasFilters ? "没有符合搜索条件的项目" : "暂无项目"} />
        )}
        search={{
          value: search,
          onChange: (value) => setSearch([...value].slice(0, SEARCH_LENGTH_LIMIT).join("")),
        }}
        pagination={current?.total === undefined ? undefined : {
          mode: "remote", page, pageSize: LEDGER_PAGE_SIZE, total: current.total, onPageChange: setPage,
        }}
        toolbar={
          <Toolbar
            aria-label="项目台账操作"
            controlStyle="default"
            search={<DataList.Search label="项目名称或资助编号" placeholder="项目名称或资助编号" />}
            start={
              <>
                <AdvisorStudentSelect
                  className="lt-project-leader-filter"
                  label="主持人"
                  value={leaderId}
                  onValueChange={(value) => change({ leaderId: value })}
                />
                <Select
                  className="lt-project-year-filter"
                  label="立项年份"
                  placeholder="立项年份"
                  mode="multiple"
                  clearable
                  options={yearOptions ?? []}
                  value={startYears}
                  disabled={!yearOptions}
                  onValueChange={(value) => change({ startYears: value.join(",") })}
                />
                {yearError && (
                  <Alert
                    title={yearError}
                    tone="error"
                    action={<Button variant="ghost" onClick={() => setYearLoadAttempt((attempt) => attempt + 1)}>重试</Button>}
                  />
                )}
                <Input
                  wrapperClassName="lt-project-funding-filter"
                  aria-label="资助来源"
                  placeholder="资助来源"
                  value={fundingSearch}
                  allowClear
                  clearLabel="清除资助来源"
                  onChange={(event) => setFundingSearch([...event.target.value].slice(0, SEARCH_LENGTH_LIMIT).join(""))}
                />
              </>
            }
            end={canManageResults(session?.effective) && (
              <Button tone="accent" variant="solid" onClick={() => setCreating(true)}>登记项目</Button>
            )}
          />
        }
        renderItem={(project) => (
          <DataList.Item
            title={
              <Link href={`/projects/${project.id}`}>
                <Text style={{ color: "var(--mt-text)", fontWeight: "normal" }}>{project.title}</Text>
              </Link>
            }
            description={
              <InlineList>
                <span>
                  <StudentProfileCard personId={project.leader.id} name={project.leader.name} />
                </span>
                {project.fundingNumber && <span>{project.fundingNumber}</span>}
                {project.startMonth && <time dateTime={project.startMonth}>{project.startMonth}</time>}
              </InlineList>
            }
          />
        )}
      />
      {creating && (
        <ProjectDialog
          close={() => setCreating(false)}
          saved={(project) => navigate(`/projects/${project.id}`)}
        />
      )}
    </PageLayout>
  );
}

export function ProjectDetailPage({ projectId }: { projectId: string }) {
  const [project, setProject] = useState<ProjectDetail>();
  const [editing, setEditing] = useState<ProjectDetail>();
  const [error, setError] = useState("");

  const pendingLoad = useRef<AbortController>(null);
  const load = useCallback(async () => {
    pendingLoad.current?.abort();
    const controller = new AbortController();
    pendingLoad.current = controller;
    const { signal } = controller;
    setError("");
    try {
      const result = await getProject(projectId, signal);
      if (signal.aborted) return;
      setProject(result.data);
      if (!result.data) setError(errorMessage(result.error, "无法读取项目"));
    } catch {
      if (signal.aborted) return;
      setProject(undefined);
      setError("无法读取项目");
    }
  }, [projectId]);

  useEffect(() => {
    void load();
    return () => pendingLoad.current?.abort();
  }, [load]);

  useDetailBreadcrumb(project?.title);
  return (
    <PageLayout
      title={project?.title ?? "项目详情"}
      bordered={false}
      actions={project?.canManage && <Button variant="outline" onClick={() => setEditing(project)}>编辑项目</Button>}
    >
      {error ? <Alert title={error} tone="error" /> : !project ? <Spinner label="加载项目" /> : (
        <div className="lt-stack">
          <Card>
            <PropertyList>
              <PropertyItem label="负责人">
                <StudentProfileCard personId={project.leader.id} name={project.leader.name} />
              </PropertyItem>
              <PropertyItem label="资助来源">{project.fundingSource ?? "—"}</PropertyItem>
              <PropertyItem label="资助编号">{project.fundingNumber ?? "—"}</PropertyItem>
              <PropertyItem label="开始年月">{project.startMonth ?? "—"}</PropertyItem>
              <PropertyItem label="结束年月">{project.endMonth ?? "—"}</PropertyItem>
            </PropertyList>
          </Card>
          <Card title="参与人">
            {project.members.length ? (
              <ol>
                {project.members.map((member) => (
                  <li key={member.id}>
                    <StudentProfileCard personId={member.id} name={member.name} />
                  </li>
                ))}
              </ol>
            ) : <Empty title="暂无参与人" />}
          </Card>
          <Card title="关联论文">
            {project.publications.length ? (
              <Table>
                <thead><tr><th>论文名称</th><th>状态</th></tr></thead>
                <tbody>
                  {project.publications.map((publication) => (
                    <tr key={publication.id}><td><Link href={`/publications/${publication.id}`}>{publication.title}</Link></td><td>{publication.status === "published" ? "已发表" : "已录用"}</td></tr>
                  ))}
                </tbody>
              </Table>
            ) : <Empty title="暂无关联论文" />}
          </Card>
          {project.id === projectId && <ResultTopics key={projectId} kind="project" recordId={projectId} />}
          {project.canManage && project.materials && (
            <ResultMaterials domain="project" editable ownerId={project.id} purposes={projectPurposes}
              files={project.materials} refresh={load} />
          )}
        </div>
      )}
      {editing && project?.canManage && (
        <ProjectDialog project={editing} close={() => setEditing(undefined)} refresh={load}
          saved={() => { setEditing(undefined); void load(); }} />
      )}
    </PageLayout>
  );
}
