import { PageLink as Link } from "../../lib/page-link";
import * as React from "react";
import {
  Alert,
  Button,
  ConfirmDialog,
  Dialog,
  Empty,
  Form,
  Input,
  PageLayout,
  Spinner,
  Table,
  Tag,
  useToast,
} from "@bixlab/mtone";
import { api, errorMessage, originHeader } from "../../lib/api";
import { useSession } from "../auth/session";
import { navigate } from "../../lib/navigation";
import { useDetailBreadcrumb } from "../../layout/breadcrumbs";
import { StudentProfileCard, useStudentDirectory } from "./StudentDirectory";
import { getDirection, listDirections, type Direction, type DirectionDetail } from "./queries";

export function DirectionsPage({ directionId }: { directionId?: string }) {
  const { session } = useSession();
  const { invalidate: invalidateStudentDirectory } = useStudentDirectory();
  const toast = useToast();
  const actor = session?.effective;
  const canManage = actor?.kind === "advisor" || Boolean(actor?.roles.includes("admin"));
  const [search, setSearch] = React.useState("");
  const [filter, setFilter] = React.useState("");
  const [reload, setReload] = React.useState(0);
  const [directions, setDirections] = React.useState<Direction[]>([]);
  const [detail, setDetail] = React.useState<DirectionDetail>();
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState<string>();
  const [editing, setEditing] = React.useState(false);
  const [name, setName] = React.useState("");
  const [saveError, setSaveError] = React.useState<string>();
  const [saving, setSaving] = React.useState(false);
  const formId = React.useId();

  React.useEffect(() => {
    const request = new AbortController();
    const { signal } = request;
    setLoading(true);
    setError(undefined);
    async function load() {
      try {
        if (directionId) {
          const result = await getDirection(directionId, signal);
          if (signal.aborted) return;
          setDetail(result.data);
          if (!result.data) setError(errorMessage(result.error, "无法读取研究方向"));
        } else {
          const result = await listDirections({ name: filter || undefined, signal });
          if (signal.aborted) return;
          setDirections(result.data ?? []);
          if (!result.data) setError(errorMessage(result.error, "无法读取研究方向"));
        }
      } catch {
        if (!signal.aborted) setError("无法读取研究方向");
      } finally {
        if (!signal.aborted) setLoading(false);
      }
    }
    void load();
    return () => request.abort();
  }, [directionId, filter, reload]);

  function openEditor() {
    setName(detail?.name ?? "");
    setSaveError(undefined);
    setEditing(true);
  }

  async function save(event: React.FormEvent) {
    event.preventDefault();
    if (saving) return;
    const value = name.trim();
    if (!value) {
      setSaveError("请填写方向名称");
      return;
    }
    setSaving(true);
    setSaveError(undefined);
    try {
      const result = detail
        ? await api.PATCH("/api/directions/{directionId}", {
          params: { path: { directionId: detail.id }, header: originHeader() },
          body: { version: detail.version, name: value },
        })
        : await api.POST("/api/directions", { params: { header: originHeader() }, body: { name: value } });
      if (result.data) {
        setEditing(false);
        if (!detail) {
          setFilter("");
          setSearch("");
        }
        setReload((current) => current + 1);
        invalidateStudentDirectory();
        toast.success({ title: detail ? "研究方向已更新" : "研究方向已创建" });
      } else {
        setSaveError(errorMessage(result.error, "无法保存研究方向"));
      }
    } catch {
      setSaveError("无法保存研究方向");
    } finally {
      setSaving(false);
    }
  }

  async function remove() {
    if (!detail) return;
    setError(undefined);
    try {
      const result = await api.DELETE("/api/directions/{directionId}", {
        params: { path: { directionId: detail.id }, query: { version: detail.version }, header: originHeader() },
      });
      if (result.response.status === 204) {
        invalidateStudentDirectory();
        toast.success({ title: "研究方向已删除" });
        navigate("/directions");
      } else {
        setError(errorMessage(result.error, "无法删除研究方向"));
      }
    } catch {
      setError("无法删除研究方向");
    }
  }

  useDetailBreadcrumb(detail?.name);
  return (
    <PageLayout title={detail?.name ?? "研究方向"} bordered={false}
      actions={canManage && (!directionId || (!loading && detail)) && (
        <div className="lt-row">
          <Button variant="solid" tone="accent" onClick={openEditor}>{directionId ? "改名" : "新建方向"}</Button>
          {detail && (
            <ConfirmDialog title={`删除「${detail.name}」？`} confirmText="删除" danger onConfirm={remove}
              trigger={<Button variant="outline" tone="danger">删除方向</Button>} />
          )}
        </div>
      )}>
      <div className="lt-stack">
        {!directionId && (
          <div className="lt-row">
            <Input.Search aria-label="按方向名称筛选" placeholder="按方向名称筛选" value={search} allowClear
              onChange={(event) => setSearch(event.target.value)} onSearch={(value) => setFilter(value.trim())}
              onClear={() => { setSearch(""); setFilter(""); }} />
          </div>
        )}
        {error && <Alert tone="error" title={error} />}
        {loading ? <Spinner label="加载研究方向" /> : directionId ? detail && (
          detail.students.length === 0 ? <Empty title="暂无所属学生" /> : (
            <Table bordered highlightOnHover>
              <thead><tr><th>学生</th><th>在组状态</th></tr></thead>
              <tbody>
                {detail.students.map((student) => (
                  <tr key={student.id}>
                    <td>
                      <StudentProfileCard
                        personId={student.id}
                        name={student.name}
                        fallback={<Link href={`/people/${student.id}`}>{student.name}</Link>}
                      />
                    </td>
                    <td><Tag tone={student.inGroup ? "success" : "neutral"}>{student.inGroup ? "在组" : "已离组"}</Tag></td>
                  </tr>
                ))}
              </tbody>
            </Table>
          )
        ) : directions.length === 0 ? <Empty title="暂无研究方向" /> : (
          <Table bordered highlightOnHover>
            <thead><tr><th>方向名称</th></tr></thead>
            <tbody>
              {directions.map((direction) => (
                <tr key={direction.id}><td><Link href={`/directions/${direction.id}`}>{direction.name}</Link></td></tr>
              ))}
            </tbody>
          </Table>
        )}
      </div>
      {editing && (
        <Dialog open title={detail ? "修改方向名称" : "新建方向"} onOpenChange={(open) => { if (!open && !saving) setEditing(false); }}
          footer={
            <div className="lt-row">
              <Button variant="ghost" disabled={saving} onClick={() => setEditing(false)}>取消</Button>
              <Button type="submit" form={formId} variant="solid" tone="accent" loading={saving}>{detail ? "保存" : "创建"}</Button>
            </div>
          }>
          <Form id={formId} onSubmit={save} className="lt-stack">
            {saveError && <Alert tone="error" title={saveError} />}
            <Form.Item label="方向名称" required>
              <Input aria-label="方向名称" required value={name} onChange={(event) => setName(event.target.value)} />
            </Form.Item>
          </Form>
        </Dialog>
      )}
    </PageLayout>
  );
}
