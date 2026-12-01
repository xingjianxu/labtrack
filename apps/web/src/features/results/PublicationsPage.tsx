import { useCallback, useEffect, useState } from "react";
import {
  Alert,
  Button,
  Card,
  Empty,
  Form,
  Input,
  Link,
  PageLayout,
  Popconfirm,
  PropertyItem,
  PropertyList,
  Select,
  Spinner,
  Table,
  useToast,
} from "@bixlab/mtone";
import type { components } from "@labtrack/api-client";
import { api, errorCode, errorMessage, originHeader } from "../../api";
import { useSession } from "../../auth";
import { navigate } from "../../router";
import { canManageResults } from "./access";
import { PublicationDialog, type Paper } from "./PublicationDialog";
import { ResultMaterials } from "./ResultMaterials";

const labels = { draft: "草稿", accepted: "已录用", published: "已发表", withdrawn: "已撤下" };
type View = "ledger" | "drafts" | "withdrawn";
type Summary = components["schemas"]["PublicationSummary"];

const publicationPurposes = [
  ["full_text", "论文全文"], ["front_cover", "刊物封面"], ["back_cover", "封底"],
  ["copyright_page", "版权页"], ["contents", "目录"],
] as const;


function PaperList({ view = "ledger", authorId, q }: { view?: View; authorId?: string; q?: string }) {
  const [rows, setRows] = useState<Summary[]>();
  const [error, setError] = useState("");
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    setRows(undefined);
    setError("");
    void api
      .GET("/api/publications", { params: { query: { view, authorId, q } }, signal })
      .then((result) => {
        if (signal.aborted) return;
        if (result.data) setRows(result.data);
        else setError(errorMessage(result.error));
      })
      .catch(() => {
        if (!signal.aborted) setError("无法读取论文");
      });
    return () => controller.abort();
  }, [view, authorId, q]);
  if (error) return <Alert tone="error" title={error} />;
  if (!rows) return <Spinner label="加载论文" />;
  if (!rows.length) return <Empty title="暂无论文" />;
  return (
    <div className="lt-table-wrap">
      <Table highlightOnHover>
        <thead>
          <tr>
            <th>论文名称</th>
            <th>作者</th>
            <th>发表年月</th>
            <th>状态</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((p) => (
            <tr key={p.id}>
              <td>
                <Link href={`/publications/${p.id}`}>{p.title}</Link>
              </td>
              <td>{p.authors.map((a) => a.name).join("、")}</td>
              <td>{p.publicationMonth ?? "—"}</td>
              <td>{labels[p.status]}</td>
            </tr>
          ))}
        </tbody>
      </Table>
    </div>
  );
}

export function AuthorPublications({ authorId }: { authorId: string }) {
  return (
    <Card title="署名论文">
      <PaperList authorId={authorId} />
    </Card>
  );
}

export function PublicationsPage() {
  const { session } = useSession();
  const actor = session?.effective;
  const manager = canManageResults(actor);
  const writer = manager || actor?.kind === "student";
  const [view, setView] = useState<View>("ledger");
  const [search, setSearch] = useState("");
  const [q, setQuery] = useState("");
  const [creating, setCreating] = useState(false);
  return (
    <PageLayout
      title="论文台账"
      bordered={false}
      actions={
        writer && (
          <Button tone="accent" variant="solid" onClick={() => setCreating(true)}>
            登记论文
          </Button>
        )
      }
    >
      <div className="lt-stack">
        <Form
          className="lt-row"
          onSubmit={(e) => {
            e.preventDefault();
            setQuery(search.trim());
          }}
        >
          {writer && (
            <Select
              label="论文范围"
              value={view}
              onValueChange={(value) => {
                if (value) setView(value as View);
              }}
              options={[
                { value: "ledger", label: "已录用与已发表" },
                { value: "drafts", label: "草稿" },
                ...(manager ? [{ value: "withdrawn", label: "已撤下" }] : []),
              ]}
            />
          )}
          <Input
            aria-label="论文名称"
            placeholder="论文名称"
            maxLength={200}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          <Button type="submit" variant="outline">
            搜索
          </Button>
        </Form>
        <PaperList view={view} q={q} />
      </div>
      {creating && (
        <PublicationDialog
          close={() => setCreating(false)}
          saved={(p) => navigate(`/publications/${p.id}`)}
        />
      )}
    </PageLayout>
  );
}

type Command = "accept" | "publish" | "withdraw" | "restore" | "deleteDraft";

export function PublicationDetailPage({ publicationId }: { publicationId: string }) {
  const { session } = useSession();
  const toast = useToast();
  const [paper, setPaper] = useState<Paper>();
  const [editing, setEditing] = useState<Paper>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const back = session?.access === "departed_read_only" ? "/profile" : "/publications";
  const load = useCallback(
    async (signal?: AbortSignal) => {
      try {
        const result = await api.GET("/api/publications/{publicationId}", {
          params: { path: { publicationId } },
          signal,
        });
        if (signal?.aborted) return;
        setPaper(result.data);
        setError(result.data ? "" : errorMessage(result.error));
      } catch {
        if (!signal?.aborted) {
          setPaper(undefined);
          setError("无法读取论文");
        }
      }
    },
    [publicationId],
  );
  useEffect(() => {
    const c = new AbortController();
    void load(c.signal);
    return () => c.abort();
  }, [load]);
  async function perform(action: Command) {
    if (!paper || busy) return;
    setBusy(true);
    setError("");
    const path = { publicationId };
    const header = originHeader();
    try {
      const result =
        action === "deleteDraft"
          ? await api.DELETE("/api/publications/{publicationId}", {
              params: { path, header, query: { version: paper.version } },
            })
          : await api.POST("/api/publications/{publicationId}/status", {
              params: { path, header },
              body: { version: paper.version, action },
            });
      if (result.response.ok) {
        if (result.response.status === 204) navigate(back);
        else if (result.data) setPaper(result.data);
        toast.success({ title: action === "deleteDraft" ? "草稿已删除" : "论文状态已更新" });
      } else {
        if (errorCode(result.error) === "STALE_VERSION") await load();
        setError(errorMessage(result.error));
      }
    } catch {
      setError("操作失败，请稍后重试");
    } finally {
      setBusy(false);
    }
  }
  const allowed = (action: Paper["actions"][number]) => paper?.actions.includes(action);
  return (
    <PageLayout
      title={paper?.title ?? "论文详情"}
      bordered={false}
      actions={
        <div className="lt-row">
          <Button variant="ghost" onClick={() => navigate(back)}>
            {back === "/profile" ? "返回我的资料" : "返回论文台账"}
          </Button>
          {allowed("edit") && (
            <Button disabled={busy} variant="outline" onClick={() => setEditing(paper)}>
              编辑论文
            </Button>
          )}
        </div>
      }
    >
      <div className="lt-stack">
        {error && <Alert tone="error" title={error} />}
        {!paper && !error && <Spinner label="加载论文" />}
        {paper && (
          <>
            <Card>
              <PropertyList>
                <PropertyItem label="状态">{labels[paper.status]}</PropertyItem>
                <PropertyItem label="作者">
                  {paper.authors.map((a) => a.name + (a.corresponding ? "（通讯作者）" : "")).join("、")}
                </PropertyItem>
                <PropertyItem label="发表载体">{paper.venueDisplay?.name ?? "—"}</PropertyItem>
                <PropertyItem label="发表年月">{paper.publicationMonth ?? "—"}</PropertyItem>
                {paper.projects.length > 0 && (
                  <PropertyItem label="资助项目">
                    <div className="lt-row">
                      {paper.projects.map((p) => (
                        <Link key={p.id} href={`/projects/${p.id}`}>
                          {p.title}
                        </Link>
                      ))}
                    </div>
                  </PropertyItem>
                )}
              </PropertyList>
            </Card>
            {paper.actions.length > 0 && (
              <div className="lt-row">
                {allowed("accept") && (
                  <Button disabled={busy} variant="outline" onClick={() => void perform("accept")}>
                    提交为已录用
                  </Button>
                )}
                {allowed("publish") && (
                  <Button
                    disabled={busy}
                    variant="solid"
                    tone="accent"
                    onClick={() => void perform("publish")}
                  >
                    {paper.status === "draft" ? "提交为已发表" : "更新为已发表"}
                  </Button>
                )}
                {allowed("restore") && (
                  <Button disabled={busy} variant="outline" onClick={() => void perform("restore")}>
                    恢复论文
                  </Button>
                )}
                {allowed("withdraw") && (
                  <Popconfirm
                    title="确认撤下论文？"
                    onConfirm={() => perform("withdraw")}
                    trigger={
                      <Button disabled={busy} variant="ghost" tone="danger">
                        撤下论文
                      </Button>
                    }
                  />
                )}
                {allowed("deleteDraft") && (
                  <Popconfirm
                    title="确认彻底删除草稿？"
                    onConfirm={() => perform("deleteDraft")}
                    trigger={
                      <Button disabled={busy} variant="ghost" tone="danger">
                        删除草稿
                      </Button>
                    }
                  />
                )}
              </div>
            )}
            {paper.materials && (
              <ResultMaterials
                domain="publication"
                ownerId={paper.id}
                purposes={publicationPurposes}
                files={paper.materials}
                editable={!!allowed("manageMaterials")}
                refresh={load}
              />
            )}
          </>
        )}
      </div>
      {editing && paper && (
        <PublicationDialog
          paper={editing}
          close={() => setEditing(undefined)}
          refresh={load}
          saved={(updated) => {
            setPaper(updated);
            setEditing(undefined);
          }}
        />
      )}
    </PageLayout>
  );
}
