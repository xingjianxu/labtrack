import { beijingTime } from "../../lib/business-time";
import { getWikiPage, listWikiPages } from "./queries";
import { useEffect, useMemo, useRef, useState } from "react";
import { Navigate } from "@tanstack/react-router";
import { Ellipsis, Pencil, Save, Send, X } from "lucide-react";
import {
  AdminLayout,
  Alert,
  Button,
  Dialog,
  Form,
  Input,
  PageLayout,
  Popover,
  Select,
  Spinner,
  Tag,
  Text,
  Toolbar,
  useToast,
} from "@bixlab/mtone";
import {
  BlockEditor,
  type BlockEditorBlock,
  type BlockEditorInput,
} from "@bixlab/mtone-blockeditor";
import "@bixlab/mtone-blockeditor/styles.css";
import type { components } from "@labtrack/api-client";
import { api, errorMessage, originHeader, uploadOwnedFile } from "../../lib/api";
import { history as routerHistory, navigate } from "../../lib/navigation";
import { collectAncestors, states, type Entry } from "./WikiDirectory";
import { useWikiWorkspace } from "./WikiWorkspace";
import { useUnsavedChanges } from "../auth/useUnsavedChanges";
import { useDetailBreadcrumbTrail } from "../../layout/breadcrumbs";

type S = components["schemas"];
type Page = S["EditorPage"] | S["ReaderPage"];
type Panel = "published" | "history" | "placement" | "delete";
type DraftContent = { title: string; blocks: BlockEditorBlock[] | null };

export function WikiPage({ pageId, editing = false }: { pageId: string; editing?: boolean }) {
  const workspace = useWikiWorkspace();
  const toast = useToast();
  const [page, setPage] = useState<Page>();
  const latestContent = useRef<DraftContent>({ title: "", blocks: null });
  const [{ title, blocks }, setContent] = useState(latestContent.current);
  const [restoredSnapshotId, setRestoredSnapshotId] = useState<string>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [writingContent, setWritingContent] = useState(false);
  const [panel, setPanel] = useState<Panel | null>(null);
  const [snapshot, setSnapshot] = useState<S["Snapshot"]>();
  const [history, setHistory] = useState<S["VersionSummary"][]>([]);
  const [entries, setEntries] = useState<Entry[]>([]);
  const [parent, setParent] = useState<string | null>(null);
  const [before, setBefore] = useState<string | null>(null);
  const pagePath = "/wiki/pages/" + pageId;
  const params = { path: { pageId }, header: originHeader() };

  function changeContent(next: DraftContent) {
    latestContent.current = next;
    setContent(next);
  }

  function apply(next: Page, submitted?: DraftContent) {
    const current = latestContent.current;
    const content = {
      title: !submitted || current.title === submitted.title ? next.snapshot.title : current.title,
      blocks: !submitted || current.blocks === submitted.blocks ? null : current.blocks,
    };
    setPage(next);
    changeContent(content);
    setPanel(null);
    setSnapshot(undefined);
    return content.title !== next.snapshot.title || content.blocks !== null;
  }
  useEffect(() => {
    const controller = new AbortController();
    getWikiPage(pageId, { signal: controller.signal })
      .then((result) => {
        if (controller.signal.aborted) return;
        if (result.data) apply(result.data);
        else setError(errorMessage(result.error, "无法打开页面"));
      })
      .catch(() => {
        if (!controller.signal.aborted) setError("无法打开页面");
      });
    return () => controller.abort();
  }, [pageId]);

  const draft = page?.view === "draft" ? page : undefined;
  const canEdit = !!draft && draft.state !== "archived";
  async function run(action: () => Promise<void>) {
    setBusy(true);
    setError("");
    try {
      await action();
    } catch (error) {
      const message = error instanceof TypeError ? "无法连接服务，请重试。"
        : error instanceof Error ? error.message : "Wiki 操作失败";
      setError(message);
    } finally {
      setBusy(false);
    }
  }
  function updated(
    result: { data?: S["EditorPage"]; error?: unknown },
    message: string,
    submitted?: DraftContent,
  ) {
    if (!result.data)
      throw new Error(errorMessage(result.error, "页面更新失败"));
    const hasNewEdits = apply(result.data, submitted);
    toast.success({ title: hasNewEdits ? `${message}，仍有未保存修改` : message });
    void workspace?.refreshDirectory();
    return result.data;
  }
  const dirty = editing && !!draft && (title !== draft.snapshot.title || blocks !== null);
  const { dialog: leaveConfirmation } = useUnsavedChanges(dirty, "退出编辑？");
  function leaveEditor() {
    const { state } = routerHistory.location;
    if ("wikiBrowsePath" in state && state.wikiBrowsePath === pagePath && routerHistory.canGoBack()) {
      routerHistory.back();
    } else {
      navigate(pagePath, { replace: true });
    }
  }
  async function mutate(
    action:
      | "save"
      | "publish"
      | "archive"
      | "unarchive"
      | "restore"
      | "move"
      | "delete",
  ) {
    if (!draft || busy) return;
    const body = { revision: draft.revision };
    const submitted = latestContent.current;
    const content = { ...body, title: submitted.title, blocks: submitted.blocks ?? draft.snapshot.blocks };
    const isContentWrite = action === "save" || action === "publish";
    if (isContentWrite) setWritingContent(true);
    await run(async () => {
      switch (action) {
        case "save":
          updated(
            await api.PUT("/api/wiki/pages/{pageId}/draft", {
              params,
              body: content,
            }),
            "草稿已保存",
            submitted,
          );
          break;
        case "publish":
          updated(
            await api.POST("/api/wiki/pages/{pageId}/publish", {
              params,
              body: dirty ? content : body,
            }),
            "页面已发布",
            submitted,
          );
          break;
        case "archive":
          updated(
            await api.PUT("/api/wiki/pages/{pageId}/archive", { params, body }),
            "页面已归档",
          );
          break;
        case "unarchive":
          updated(
            await api.DELETE("/api/wiki/pages/{pageId}/archive", {
              params: { ...params, query: body },
            }),
            "已恢复为草稿",
          );
          break;
        case "restore":
          if (snapshot) {
            const next = updated(
              await api.POST(
                "/api/wiki/pages/{pageId}/versions/{versionId}/restore",
                {
                  params: {
                    ...params,
                    path: { pageId, versionId: snapshot.id },
                  },
                  body,
                },
              ),
              "历史版本已恢复到草稿",
            );
            setRestoredSnapshotId(next.snapshot.id);
          }
          break;
        case "move":
          updated(
            await api.PUT("/api/wiki/pages/{pageId}/placement", {
              params,
              body: { ...body, parentId: parent, beforeId: before },
            }),
            "目录位置已更新",
          );
          break;
        case "delete": {
          const result = await api.DELETE("/api/wiki/pages/{pageId}", {
            params: { ...params, query: body },
          });
          if (!result.response.ok)
            throw new Error(errorMessage(result.error, "删除失败"));
          await workspace?.refreshDirectory();
          navigate("/wiki", { replace: true });
          break;
        }
      }
    });
    if (isContentWrite) setWritingContent(false);
  }
  async function open(next: Panel) {
    await run(async () => {
      setSnapshot(undefined);
      if (next === "published") {
        const r = await getWikiPage(pageId, { query: { view: "published" } });
        if (!r.data) throw new Error(errorMessage(r.error, "无法预览"));
        setSnapshot(r.data.snapshot);
      } else if (next === "history") {
        const r = await api.GET("/api/wiki/pages/{pageId}/versions", {
          params: { path: { pageId } },
        });
        if (!r.data) throw new Error(errorMessage(r.error, "无法读取版本"));
        setHistory(r.data);
      } else if (next === "placement") {
        const directory = workspace?.catalog ?? (await listWikiPages({ includeArchived: true })).data;
        if (!directory) throw new Error("无法读取目录");
        setEntries(directory);
        setParent(page?.parentId ?? null);
        setBefore(null);
      }
      setPanel(next);
    });
  }
  function inspect(versionId: string) {
    return run(async () => {
      const r = await api.GET("/api/wiki/pages/{pageId}/versions/{versionId}", {
        params: { path: { pageId, versionId } },
      });
      if (!r.data) throw new Error(errorMessage(r.error, "无法读取历史版本"));
      setSnapshot(r.data);
    });
  }
  const catalog = workspace?.catalog;
  const id = page?.id;
  const parentId = page?.parentId;
  const ancestorLinks = useMemo(() => {
    if (!id || !parentId || !catalog) return;
    const byId = new Map(catalog.map((entry) => [entry.id, entry]));
    return collectAncestors(byId, id, parentId).reverse().map((entry) => ({
      label: entry.title,
      href: "/wiki/pages/" + entry.id,
    }));
  }, [catalog, id, parentId]);
  useDetailBreadcrumbTrail(page?.snapshot.title, ancestorLinks);
  if (!page)
    return error ? (
      <Alert tone="error" title={error} />
    ) : (
      <Spinner label="加载 Wiki 页面" />
    );
  if (editing && !canEdit)
    return <Navigate to="/wiki/pages/$pageId" params={{ pageId }} replace />;

  const formError = error && <Alert tone="error" title={error} />;
  return (
    <PageLayout
      bordered={false}
      title={page.snapshot.title}
    >
      {draft && (
        <AdminLayout.HeaderActions>
          <Toolbar
            className="lt-wiki-page-actions"
            background="white"
            aria-label="Wiki 页面操作"
            start={
              <Text className="lt-wiki-page-status">
                {draft.state === "draft" ? (
                  <Tag size="sm" tone="warning" variant="outlined">
                    {states.draft}
                  </Tag>
                ) : (
                  <span>{states[draft.state]}</span>
                )}
                {dirty && <Tag size="sm" tone="warning">尚未保存</Tag>}
                {draft.publishedVersionId &&
                  draft.publishedVersionId !== draft.snapshot.id && (
                    <span>有未发布修订</span>
                  )}
              </Text>
            }
            end={
              <>
                {!editing && canEdit && (
                  <Button
                    aria-label="编辑"
                    title="编辑"
                    icon={<Pencil />}
                    variant="ghost"
                    disabled={busy}
                    onClick={() => routerHistory.push(pagePath + "/edit", { wikiBrowsePath: pagePath })}
                  >
                    <span className="lt-wiki-action-label">编辑</span>
                  </Button>
                )}
                {editing && (
                  <>
                    <Button
                      aria-label="保存草稿"
                      title="保存草稿"
                      icon={<Save />}
                      variant="ghost"
                      disabled={busy || !title.trim()}
                      onClick={() => mutate("save")}
                    >
                      <span className="lt-wiki-action-label">保存草稿</span>
                    </Button>
                    <Button
                      aria-label="发布"
                      title="发布"
                      icon={<Send />}
                      variant="ghost"
                      tone="accent"
                      disabled={busy || !title.trim()}
                      onClick={() => mutate("publish")}
                    >
                      <span className="lt-wiki-action-label">发布</span>
                    </Button>
                    <Button
                      iconOnly
                      variant="ghost"
                      aria-label="退出编辑"
                      title="退出编辑"
                      icon={<X />}
                      disabled={busy}
                      onClick={leaveEditor}
                    />
                  </>
                )}
                <Popover.Menu
                  align="end"
                  label="Wiki 更多操作"
                  trigger={
                    <Button iconOnly variant="ghost" aria-label="更多页面操作">
                      <Ellipsis />
                    </Button>
                  }
                  items={[
                    ...(draft.publishedVersionId
                      ? [{
                          key: "published",
                          label: "预览已发布版本",
                          disabled: busy,
                          onSelect: () => open("published"),
                        }]
                      : []),
                    {
                      key: "history",
                      label: "版本历史",
                      disabled: busy,
                      onSelect: () => open("history"),
                    },
                    {
                      key: "placement",
                      label: "移动页面",
                      disabled: busy || dirty,
                      onSelect: () => open("placement"),
                    },
                    {
                      key: "archive",
                      label: canEdit ? "归档" : "取消归档",
                      disabled: busy || dirty,
                      onSelect: () => mutate(canEdit ? "archive" : "unarchive"),
                    },
                    {
                      key: "delete",
                      label: "删除页面",
                      danger: true,
                      disabled: busy || dirty,
                      onSelect: () => open("delete"),
                    },
                  ]}
                />
              </>
            }
          />
        </AdminLayout.HeaderActions>
      )}
      <div className="lt-stack">
        {!panel && formError}
        {editing && (
          <Form.Item label="标题">
            <Input
              aria-label="标题"
              readOnly={busy && !writingContent}
              maxLength={200}
              value={title}
              onChange={(e) => changeContent({ ...latestContent.current, title: e.target.value })}
            />
          </Form.Item>
        )}
        <div inert={editing && busy && !writingContent} aria-busy={editing && busy}>
          <BlockEditor
            documentKey={restoredSnapshotId ?? pageId}
            initialContent={page.snapshot.blocks as BlockEditorInput[]}
            label="Wiki 正文"
            locale="zh"
            readOnly={!editing}
            onChange={editing ? (blocks) => changeContent({ ...latestContent.current, blocks }) : undefined}
            uploadFile={
              editing
                ? async (file) =>
                    "/api/files/" +
                    (await uploadOwnedFile("wiki-page", pageId, "resource", file))
                      .id
                : undefined
            }
          />
        </div>
        {page.snapshot.attachments.map((file) => (
          <a key={file.id} href={"/api/files/" + file.id}>
            {file.filename}
          </a>
        ))}
      </div>
      {editing && leaveConfirmation}
      {panel && (
        <Dialog
          open
          title={
            {
              published: "已发布版本",
              history: "版本历史",
              placement: "移动页面",
              delete: "删除页面",
            }[panel]
          }
          onOpenChange={(value) => {
            if (!value && !busy) setPanel(null);
          }}
        >
          <div className="lt-stack">
            {formError}
            {panel === "delete" && (
              <>
                <p>从目录移除“{page.snapshot.title}”？历史版本将保留。</p>
                <Button disabled={busy} onClick={() => mutate("delete")}>
                  确认删除
                </Button>
              </>
            )}
            {panel === "history" &&
              history.map((v) => (
                <Button
                  key={v.id}
                  disabled={busy}
                  onClick={() => inspect(v.id)}
                >
                  {v.title} · {beijingTime(v.createdAt, true)}
                </Button>
              ))}
            {(panel === "history" || panel === "published") && snapshot && (
              <>
                <h3>{snapshot.title}</h3>
                <BlockEditor
                  documentKey={snapshot.id}
                  initialContent={snapshot.blocks as BlockEditorInput[]}
                  readOnly
                  label="预览正文"
                  locale="zh"
                />
                {snapshot.attachments.map((f) => (
                  <a key={f.id} href={"/api/files/" + f.id}>
                    {f.filename}
                  </a>
                ))}
                {panel === "history" && editing && (
                  <Button
                    disabled={busy || dirty}
                    onClick={() => mutate("restore")}
                  >
                    恢复到草稿
                  </Button>
                )}
              </>
            )}
            {panel === "placement" && (
              <>
                <Form.Item label="父页面">
                  <Select
                    aria-label="父页面"
                    value={parent ?? ""}
                    options={[
                      { value: "", label: "顶层" },
                      ...entries
                        .filter(
                          (e) => e.id !== pageId && e.state !== "archived",
                        )
                        .map((e) => ({ value: e.id, label: e.title })),
                    ]}
                    onValueChange={(v) => {
                      setParent(v || null);
                      setBefore(null);
                    }}
                  />
                </Form.Item>
                <Form.Item label="排在此页之前">
                  <Select
                    aria-label="排在此页之前"
                    value={before ?? ""}
                    options={[
                      { value: "", label: "同级末尾" },
                      ...entries
                        .filter((e) => e.parentId === parent && e.id !== pageId)
                        .map((e) => ({ value: e.id, label: e.title })),
                    ]}
                    onValueChange={(v) => setBefore(v || null)}
                  />
                </Form.Item>
                <Button disabled={busy} onClick={() => mutate("move")}>
                  保存位置
                </Button>
              </>
            )}
          </div>
        </Dialog>
      )}
    </PageLayout>
  );
}
