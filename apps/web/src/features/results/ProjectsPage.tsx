import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Alert, Button, Card, DataList, DatePicker, Empty, InlineList, Input, Link, PageLayout,
  PropertyItem, PropertyList, Spinner, Table, Text, Toolbar, type DatePickerRange,
} from "@bixlab/mtone";
import { errorMessage } from "../../lib/api";
import { useSession } from "../auth/session";
import { AdvisorStudentSelect } from "../people/AdvisorStudentSelect";
import { navigate } from "../../lib/navigation";
import { canManageResults } from "./access";
import { ProjectDialog } from "./ProjectDialog";
import { ResultMaterials } from "./ResultMaterials";
import { projectPurposes } from "./material-purposes";
import { useDetailBreadcrumb } from "../../layout/breadcrumbs";
import { getProject, listProjects, type Project, type ProjectDetail, type ProjectQuery } from "./queries";

const SEARCH_DEBOUNCE_MS = 150;
const SEARCH_LENGTH_LIMIT = 200;

export function ProjectsPage() {
  const { session } = useSession();
  const [search, setSearch] = useState("");
  const [fundingSearch, setFundingSearch] = useState("");
  const [textFilters, setTextFilters] = useState<Pick<ProjectQuery, "q" | "fundingSource">>({});
  const [leaderId, setLeaderId] = useState<string | null>(null);
  const [startRange, setStartRange] = useState<DatePickerRange | null>(null);
  const [page, setPage] = useState(1);
  const [result, setResult] = useState<{ filters: ProjectQuery; projects?: Project[]; error?: string }>();
  const [creating, setCreating] = useState(false);

  const filters = useMemo<ProjectQuery>(() => ({
    ...textFilters,
    leaderId: leaderId ?? undefined,
    startMonthFrom: startRange?.[0].slice(0, 7),
    startMonthTo: startRange?.[1].slice(0, 7),
  }), [textFilters, leaderId, startRange]);
  const hasFilters = Object.values(filters).some(Boolean);

  useEffect(() => {
    const q = search.trim() || undefined;
    const fundingSource = fundingSearch.trim() || undefined;
    if (q === textFilters.q && fundingSource === textFilters.fundingSource) return;
    const commitSearch = () => {
      setPage(1);
      setTextFilters({ q, fundingSource });
    };
    if ((!q && textFilters.q) || (!fundingSource && textFilters.fundingSource)) {
      commitSearch();
      return;
    }
    const timer = window.setTimeout(commitSearch, SEARCH_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [search, fundingSearch, textFilters]);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    void listProjects({ ...filters, signal }).then((response) => {
      if (signal.aborted) return;
      if (response.data) setResult({ filters, projects: response.data });
      else setResult({ filters, error: errorMessage(response.error, "无法读取项目台账") });
    }).catch(() => {
      if (!signal.aborted) setResult({ filters, error: "无法读取项目台账" });
    });
    return () => controller.abort();
  }, [filters]);

  const current = result?.filters === filters ? result : undefined;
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
        pagination={current?.projects && { page, pageSize: 10, onPageChange: setPage }}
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
                  onValueChange={(value) => {
                    setLeaderId(value);
                    setPage(1);
                  }}
                />
                <div className="lt-project-date-filter">
                  <Text>立项时间</Text>
                  <DatePicker
                    label="立项时间"
                    mode="range"
                    precision="month"
                    value={startRange}
                    onValueChange={(value) => {
                      setStartRange(value);
                      setPage(1);
                    }}
                  />
                </div>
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
                <Text strong>{project.title}</Text>
              </Link>
            }
            description={
              <InlineList>
                <span>{project.leader.name}</span>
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
              <PropertyItem label="负责人">{project.leader.name}</PropertyItem>
              <PropertyItem label="资助来源">{project.fundingSource ?? "—"}</PropertyItem>
              <PropertyItem label="资助编号">{project.fundingNumber ?? "—"}</PropertyItem>
              <PropertyItem label="开始年月">{project.startMonth ?? "—"}</PropertyItem>
              <PropertyItem label="结束年月">{project.endMonth ?? "—"}</PropertyItem>
            </PropertyList>
          </Card>
          <Card title="参与人">
            {project.members.length ? (
              <ol>{project.members.map((member) => <li key={member.id}>{member.name}</li>)}</ol>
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
