import { useCallback, useEffect, useRef, useState } from "react";
import { Alert, Button, Card, Empty, Form, Input, Link, PageLayout, PropertyItem, PropertyList, Spinner, Table } from "@bixlab/mtone";
import type { components } from "@labtrack/api-client";
import { api, errorMessage } from "../../api";
import { useSession } from "../../auth";
import { navigate } from "../../router";
import { canManageResults } from "./access";
import { ProjectDialog } from "./ProjectDialog";
import { ResultMaterials } from "./ResultMaterials";

type Project = components["schemas"]["Project"];
type ProjectDetail = components["schemas"]["ProjectDetail"];

const projectPurposes = [
  ["approval_notice", "立项通知"],
  ["completion_certificate", "结题证明"],
  ["task_statement", "任务书"],
  ["contract", "合同"],
] as const;

export function ProjectsPage() {
  const { session } = useSession();
  const [search, setSearch] = useState("");
  const [query, setQuery] = useState("");
  const [projects, setProjects] = useState<Project[]>();
  const [error, setError] = useState("");
  const [creating, setCreating] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    setError("");
    setProjects(undefined);
    void api.GET("/api/projects", {
      params: { query: { q: query || undefined } },
      signal: controller.signal,
    }).then((result) => {
      if (controller.signal.aborted) return;
      if (result.data) setProjects(result.data);
      else setError(errorMessage(result.error, "无法读取项目台账"));
    }).catch(() => {
      if (!controller.signal.aborted) setError("无法读取项目台账");
    });
    return () => controller.abort();
  }, [query]);

  return (
    <PageLayout
      title="项目台账"
      bordered={false}
      actions={canManageResults(session?.effective) && (
        <Button tone="accent" variant="solid" onClick={() => setCreating(true)}>登记项目</Button>
      )}
    >
      <div className="lt-stack">
        <Form className="lt-row" onSubmit={(event) => { event.preventDefault(); setQuery(search.trim()); }}>
          <Input aria-label="项目名称或资助编号" placeholder="项目名称或资助编号" maxLength={200} value={search}
            onChange={(event) => setSearch(event.target.value)} />
          <Button variant="outline" type="submit">搜索</Button>
        </Form>
        {error ? <Alert title={error} tone="error" /> : !projects ? <Spinner label="加载项目" /> :
          projects.length === 0 ? <Empty title="暂无项目" /> : (
            <div className="lt-table-wrap">
              <Table highlightOnHover>
                <thead><tr><th>项目名称</th><th>负责人</th><th>资助编号</th><th>开始年月</th></tr></thead>
                <tbody>
                  {projects.map((project) => (
                    <tr key={project.id}>
                      <td><Link href={`/projects/${project.id}`}>{project.title}</Link></td>
                      <td>{project.leader.name}</td>
                      <td>{project.fundingNumber ?? "—"}</td>
                      <td>{project.startMonth ?? "—"}</td>
                    </tr>
                  ))}
                </tbody>
              </Table>
            </div>
          )}
      </div>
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
      const result = await api.GET("/api/projects/{projectId}", {
        params: { path: { projectId } },
        signal,
      });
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

  return (
    <PageLayout
      title={project?.title ?? "项目详情"}
      bordered={false}
      actions={(
        <>
          <Button variant="ghost" onClick={() => navigate("/projects")}>返回项目台账</Button>
          {project?.canManage && <Button variant="outline" onClick={() => setEditing(project)}>编辑项目</Button>}
        </>
      )}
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
