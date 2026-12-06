import { useCallback, useEffect, useRef, useState } from "react";
import {
  Alert, Button, Card, DataList, Empty, InlineList, Link, PageLayout, PropertyItem, PropertyList,
  Spinner, Table, Text, Toolbar,
} from "@bixlab/mtone";
import { errorMessage } from "../../lib/api";
import { useSession } from "../auth/session";
import { navigate } from "../../lib/navigation";
import { canManageResults } from "./access";
import { ProjectDialog } from "./ProjectDialog";
import { ResultMaterials } from "./ResultMaterials";
import { projectPurposes } from "./material-purposes";
import { useDetailBreadcrumb } from "../../layout/breadcrumbs";
import { getProject, listProjects, type Project, type ProjectDetail } from "./queries";

const SEARCH_DEBOUNCE_MS = 150;
const SEARCH_LENGTH_LIMIT = 200;

export function ProjectsPage() {
  const { session } = useSession();
  const [search, setSearch] = useState("");
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(1);
  const [result, setResult] = useState<{ query: string; projects?: Project[]; error?: string }>();
  const [creating, setCreating] = useState(false);

  useEffect(() => {
    const nextQuery = search.trim();
    if (nextQuery === query) return;
    const commitSearch = () => {
      setResult(undefined);
      setPage(1);
      setQuery(nextQuery);
    };
    if (!nextQuery) {
      commitSearch();
      return;
    }
    const timer = window.setTimeout(commitSearch, SEARCH_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [search, query]);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    void listProjects({ q: query || undefined, signal }).then((response) => {
      if (signal.aborted) return;
      if (response.data) setResult({ query, projects: response.data });
      else setResult({ query, error: errorMessage(response.error, "无法读取项目台账") });
    }).catch(() => {
      if (!signal.aborted) setResult({ query, error: "无法读取项目台账" });
    });
    return () => controller.abort();
  }, [query]);

  const current = result?.query === query ? result : undefined;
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
          <Empty title={query ? "没有符合搜索条件的项目" : "暂无项目"} />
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
                <span>负责人 {project.leader.name}</span>
                {project.fundingNumber && <span>资助编号 {project.fundingNumber}</span>}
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
