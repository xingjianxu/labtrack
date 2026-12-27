import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { Outlet } from "@tanstack/react-router";
import {
  Alert,
  Button,
  Dialog,
  Form,
  Input,
  Select,
  SplitterLayout,
  useToast,
} from "@bixlab/mtone";
import { api, errorMessage, originHeader } from "../../lib/api";
import { navigate, useRoute } from "../../lib/navigation";
import { useSession } from "../auth/session";
import { listWikiPages } from "./queries";
import {
  WikiDirectoryPanel,
  findFirstEntryId,
  type Entry,
} from "./WikiDirectory";

type WikiWorkspaceContextValue = {
  entries: Entry[] | undefined;
  catalog: Entry[] | undefined;
  loading: boolean;
  error: string;
  query: string;
  archived: boolean;
  manager: boolean;
  activePageId?: string;
  firstEntryId?: string;
  refreshDirectory: () => Promise<void>;
  openCreate: (parentId?: string | null) => Promise<void>;
};

const WikiWorkspaceContext = createContext<WikiWorkspaceContextValue | null>(
  null,
);

export function useWikiWorkspace() {
  return useContext(WikiWorkspaceContext);
}

function useCompactViewport(query = "(max-width: 767px)") {
  const [compact, setCompact] = useState(() =>
    typeof window !== "undefined" ? window.matchMedia(query).matches : false,
  );
  useEffect(() => {
    const media = window.matchMedia(query);
    setCompact(media.matches);
    const onChange = (event: MediaQueryListEvent) => setCompact(event.matches);
    media.addEventListener("change", onChange);
    return () => media.removeEventListener("change", onChange);
  }, [query]);
  return compact;
}

function useWikiDirectory(query: string | undefined, includeArchived: boolean) {
  const [entries, setEntries] = useState<Entry[]>();
  const [loading, setLoading] = useState(true);
  const [loadedKey, setLoadedKey] = useState<string>();
  const [error, setError] = useState("");
  const abortRef = useRef<AbortController | null>(null);
  const filters = useRef({ query, includeArchived });
  useLayoutEffect(() => {
    filters.current = { query, includeArchived };
  }, [query, includeArchived]);

  const reload = useCallback(async () => {
    abortRef.current?.abort();
    const { query: q, includeArchived } = filters.current;
    if (q === undefined) return;

    const controller = new AbortController();
    abortRef.current = controller;
    setLoading(true);
    setError("");
    try {
      const result = await listWikiPages({ q, includeArchived }, controller.signal);
      if (controller.signal.aborted) return;
      if (result.data) {
        setEntries(result.data);
        setLoadedKey(JSON.stringify([q, includeArchived]));
      } else {
        setError(errorMessage(result.error, "目录加载失败"));
      }
    } catch {
      if (!controller.signal.aborted) setError("目录加载失败");
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }, []);

  useEffect(() => {
    void reload();
    return () => abortRef.current?.abort();
  }, [query, includeArchived, reload]);

  const stale = loadedKey !== JSON.stringify([query, includeArchived]);
  return {
    entries: stale ? undefined : entries,
    loading: loading || (!error && stale),
    error,
    reload,
  };
}

export function WikiWorkspace() {
  const { session } = useSession();
  const { pathname } = useRoute();
  const toast = useToast();
  const toastRef = useRef(toast);
  toastRef.current = toast;
  const compact = useCompactViewport();
  const manager = Boolean(
    session?.access === "full" &&
      session.effective.inGroup &&
      (session.effective.kind === "advisor" ||
        session.effective.roles.includes("admin")),
  );

  const [query, setQuery] = useState("");
  const [composing, setComposing] = useState(false);
  const [debouncedQuery, setDebouncedQuery] = useState("");
  const [archived, setArchived] = useState(false);

  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState("");
  const [title, setTitle] = useState("");
  const [parent, setParent] = useState<string | null>(null);
  const [parents, setParents] = useState<Entry[]>([]);
  const [busy, setBusy] = useState(false);

  const inputQuery = query.trim();
  useEffect(() => {
    if (composing || !inputQuery) {
      setDebouncedQuery("");
      return;
    }
    const timer = window.setTimeout(() => setDebouncedQuery(inputQuery), 250);
    return () => window.clearTimeout(timer);
  }, [composing, inputQuery]);

  const searchQuery = !composing && inputQuery === debouncedQuery ? debouncedQuery || undefined : undefined;
  const { entries: catalog, loading: catalogLoading, error: catalogError, reload: reloadCatalog } =
    useWikiDirectory("", manager);
  const { entries: matches, loading: searchLoading, error: searchError, reload: reloadSearch } =
    useWikiDirectory(searchQuery, manager);
  const visibleEntries = useMemo(() => {
    const entries = inputQuery ? matches : catalog;
    return archived ? entries : entries?.filter((entry) => entry.state !== "archived");
  }, [inputQuery, matches, archived, catalog]);
  const loading = inputQuery ? !searchQuery || searchLoading : catalogLoading;
  const error = inputQuery ? searchQuery ? searchError : "" : catalogError;

  const refreshDirectory = useCallback(async () => {
    await Promise.all([reloadCatalog(), reloadSearch()]);
  }, [reloadCatalog, reloadSearch]);

  const rawPageId = pathname.match(/^\/wiki\/pages\/([^/]+)(?:\/edit)?\/?$/i)?.[1];
  const activePageId = useMemo(() => {
    if (!rawPageId) return undefined;
    const lowered = rawPageId.toLowerCase();
    return (
      visibleEntries?.find((e) => e.id.toLowerCase() === lowered)?.id ??
      rawPageId
    );
  }, [visibleEntries, rawPageId]);

  const priorPageId = useRef(activePageId);
  useEffect(() => {
    if (activePageId !== priorPageId.current && activePageId && searchQuery) {
      void reloadCatalog();
    }
    priorPageId.current = activePageId;
  }, [activePageId, reloadCatalog, searchQuery]);

  const firstEntryId = useMemo(
    () => (visibleEntries ? findFirstEntryId(visibleEntries) : undefined),
    [visibleEntries],
  );

  const openCreate = useCallback(async (initialParentId: string | null = null) => {
    if (!catalog) {
      toastRef.current.error({ title: catalogError || "目录正在加载，请稍候" });
      return;
    }
    setParents(catalog.filter((page) => page.state !== "archived"));
    setTitle("");
    setParent(initialParentId);
    setCreateError("");
    setCreating(true);
  }, [catalog, catalogError]);

  async function create() {
    setBusy(true);
    setCreateError("");
    try {
      const result = await api.POST("/api/wiki/pages", {
        params: { header: originHeader() },
        body: { title, parentId: parent },
      });
      if (!result.data) {
        throw new Error(errorMessage(result.error, "创建失败"));
      }
      setCreating(false);
      navigate("/wiki/pages/" + result.data.id);
      void refreshDirectory();
    } catch (e) {
      setCreateError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const contextValue = useMemo<WikiWorkspaceContextValue>(
    () => ({
      entries: visibleEntries,
      catalog,
      loading,
      error,
      query,
      archived,
      manager,
      activePageId,
      firstEntryId,
      refreshDirectory,
      openCreate,
    }),
    [
      visibleEntries,
      catalog,
      loading,
      error,
      query,
      archived,
      manager,
      activePageId,
      firstEntryId,
      refreshDirectory,
      openCreate,
    ],
  );

  return (
    <WikiWorkspaceContext.Provider value={contextValue}>
      <SplitterLayout
        className="lt-wiki-splitter"
        orientation={compact ? "vertical" : "horizontal"}
        separatorVariant="default"
        separatorBordered
        storageKey={
          compact
            ? "labtrack-wiki-splitter-vertical"
            : "labtrack-wiki-splitter"
        }
      >
        <SplitterLayout.Panel
          id="wiki-directory"
          label="Wiki 目录"
          defaultSize={compact ? "38%" : 280}
          min={compact ? 140 : 200}
          max={compact ? "65%" : "45%"}
          collapsible
          groupResizeBehavior={
            compact ? "preserve-relative-size" : "preserve-pixel-size"
          }
        >
          <WikiDirectoryPanel
            entries={visibleEntries}
            loading={loading}
            error={error}
            query={query}
            onQueryChange={setQuery}
            onCompositionChange={setComposing}
            archived={archived}
            onArchivedChange={setArchived}
            manager={manager}
            activePageId={activePageId}
            onOpenCreate={openCreate}
          />
        </SplitterLayout.Panel>
        <SplitterLayout.Panel
          id="wiki-page"
          label="Wiki 页面"
          min={compact ? "35%" : "40%"}
        >
          <div className="lt-wiki-main">
            <Outlet />
          </div>
        </SplitterLayout.Panel>
      </SplitterLayout>

      {creating && (
        <Dialog
          open
          title="新建 Wiki 页面"
          onOpenChange={(open) => {
            if (!open && !busy) setCreating(false);
          }}
        >
          <Form
            className="lt-stack"
            onSubmit={(e) => {
              e.preventDefault();
              void create();
            }}
          >
            {createError && <Alert tone="error" title={createError} />}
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
    </WikiWorkspaceContext.Provider>
  );
}
