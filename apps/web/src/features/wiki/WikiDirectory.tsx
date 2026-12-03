import { useEffect, useState } from "react";
import {
  Alert,
  Button,
  Dialog,
  Empty,
  Form,
  Input,
  PageLayout,
  Select,
  Spinner,
} from "@bixlab/mtone";
import type { components } from "@labtrack/api-client";
import { api, errorMessage, originHeader } from "../../lib/api";
import { useSession } from "../auth/session";
import { navigate } from "../../lib/navigation";

export type Entry = components["schemas"]["Entry"];
export const states = {
  draft: "草稿",
  published: "已发布",
  archived: "已归档",
};

export function WikiDirectory() {
  const { session } = useSession();
  const manager =
    session?.effective.kind === "advisor" ||
    session?.effective.roles.includes("admin");
  const [entries, setEntries] = useState<Entry[]>();
  const [query, setQuery] = useState("");
  const [archived, setArchived] = useState(false);
  const [error, setError] = useState("");
  const [creating, setCreating] = useState(false);
  const [title, setTitle] = useState("");
  const [parent, setParent] = useState<string | null>(null);
  const [parents, setParents] = useState<Entry[]>([]);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    setError("");
    api
      .GET("/api/wiki/pages", {
        params: { query: { q: query, includeArchived: archived } },
        signal: controller.signal,
      })
      .then((result) => {
        if (controller.signal.aborted) return;
        if (result.data) setEntries(result.data);
        else setError(errorMessage(result.error, "目录加载失败"));
      })
      .catch(() => {
        if (!controller.signal.aborted) setError("目录加载失败");
      });
    return () => controller.abort();
  }, [query, archived]);

  async function openCreate() {
    try {
      const result = await api.GET("/api/wiki/pages");
      if (!result.data)
        throw new Error(errorMessage(result.error, "目录加载失败"));
      setParents(result.data);
      setTitle("");
      setParent(null);
      setError("");
      setCreating(true);
    } catch (e) {
      setError((e as Error).message);
    }
  }
  async function create() {
    setBusy(true);
    try {
      const result = await api.POST("/api/wiki/pages", {
        params: { header: originHeader() },
        body: { title, parentId: parent },
      });
      if (!result.data) throw new Error(errorMessage(result.error, "创建失败"));
      navigate("/wiki/pages/" + result.data.id);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const children = new Map<string | null, Entry[]>();
  for (const entry of entries ?? []) {
    const siblings = children.get(entry.parentId) ?? [];
    siblings.push(entry);
    children.set(entry.parentId, siblings);
  }
  function branch(items: Entry[]) {
    return (
      <ul>
        {items.map((item) => (
          <li key={item.id}>
            <a href={"/wiki/pages/" + item.id}>{item.title}</a>
            {manager && <span> · {states[item.state]}</span>}
            {item.snippet && <p>{item.snippet}</p>}
            {!query.trim() &&
              children.has(item.id) &&
              branch(children.get(item.id)!)}
          </li>
        ))}
      </ul>
    );
  }
  return (
    <PageLayout
      title="团队 Wiki"
      actions={manager && <Button onClick={openCreate}>新建页面</Button>}
    >
      <div className="lt-stack">
        <Input
          aria-label="搜索 Wiki"
          placeholder="搜索标题或正文"
          maxLength={200}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        {manager && (
          <label>
            <input
              type="checkbox"
              checked={archived}
              onChange={(e) => setArchived(e.target.checked)}
            />{" "}
            显示已归档页面
          </label>
        )}
        {error && !creating && <Alert tone="error" title={error} />}
        {!entries ? (
          <Spinner label="加载目录" />
        ) : entries.length ? (
          branch(query.trim() ? entries : (children.get(null) ?? []))
        ) : (
          <Empty title={query ? "没有匹配的页面" : "暂无页面"} />
        )}
      </div>
      {creating && (
        <Dialog open title="新建 Wiki 页面" onOpenChange={setCreating}>
          <Form
            className="lt-stack"
            onSubmit={(e) => {
              e.preventDefault();
              void create();
            }}
          >
            {error && <Alert tone="error" title={error} />}
            <Form.Item label="标题" required>
              <Input
                aria-label="标题"
                value={title}
                maxLength={200}
                required
                onChange={(e) => setTitle(e.target.value)}
              />
            </Form.Item>
            <Form.Item label="父页面">
              <Select
                aria-label="父页面"
                value={parent ?? ""}
                options={[
                  { value: "", label: "顶层" },
                  ...parents.map((p) => ({ value: p.id, label: p.title })),
                ]}
                onValueChange={(v) => setParent(v || null)}
              />
            </Form.Item>
            <Button type="submit" disabled={!title.trim() || busy}>
              创建页面
            </Button>
          </Form>
        </Dialog>
      )}
    </PageLayout>
  );
}
