import { useEffect, useMemo, useRef, useState } from "react";
import { Plus } from "lucide-react";
import {
  Alert,
  Button,
  Checkbox,
  Empty,
  Icon,
  Input,
  Spinner,
  Tag,
  Text,
  Tree,
  type TreeItem,
  type TreeKey,
} from "@bixlab/mtone";
import type { components } from "@labtrack/api-client";
import { navigate } from "../../lib/navigation";
import { useWikiWorkspace } from "./WikiWorkspace";

export type Entry = components["schemas"]["Entry"];
export const states = {
  draft: "草稿",
  published: "已发布",
  archived: "已归档",
};

export function findFirstEntryId(entries: Entry[]): string | undefined {
  if (!entries.length) return undefined;
  const ids = new Set(entries.map((entry) => entry.id));
  const firstRoot = entries.find(
    (entry) => !entry.parentId || !ids.has(entry.parentId),
  );
  return (firstRoot ?? entries[0]).id;
}

function buildTree(entries: Entry[]) {
  const byId = new Map<string, Entry>();
  for (const entry of entries) byId.set(entry.id, entry);

  const childrenMap = new Map<string | null, Entry[]>();
  for (const entry of entries) {
    const parentKey =
      entry.parentId && byId.has(entry.parentId) ? entry.parentId : null;
    const list = childrenMap.get(parentKey) ?? [];
    list.push(entry);
    childrenMap.set(parentKey, list);
  }

  const visited = new Set<string>();
  const branchIds: string[] = [];
  function toItems(parentKey: string | null): TreeItem[] {
    const list = childrenMap.get(parentKey) ?? [];
    const items: TreeItem[] = [];
    for (const entry of list) {
      if (visited.has(entry.id)) continue;
      visited.add(entry.id);
      const childItems = toItems(entry.id);
      if (childItems.length > 0) branchIds.push(entry.id);
      items.push({
        id: entry.id,
        label: entry.title,
        children: childItems.length ? childItems : undefined,
        isLeaf: childItems.length === 0,
      });
    }
    return items;
  }

  return { items: toItems(null), byId, branchIds };
}

export function collectAncestors(
  byId: ReadonlyMap<string, Entry>,
  targetId: string,
  parentId = byId.get(targetId)?.parentId ?? null,
) {
  const ancestors: Entry[] = [];
  const seen = new Set<string>([targetId]);
  while (parentId && !seen.has(parentId)) {
    const parent = byId.get(parentId);
    if (!parent) break;
    ancestors.push(parent);
    seen.add(parent.id);
    parentId = parent.parentId;
  }
  return ancestors;
}

export function WikiDirectoryPanel({
  entries,
  loading,
  error,
  query,
  onQueryChange,
  archived,
  onArchivedChange,
  manager,
  activePageId,
  onOpenCreate,
}: {
  entries: Entry[] | undefined;
  loading: boolean;
  error: string;
  query: string;
  onQueryChange: (next: string) => void;
  archived: boolean;
  onArchivedChange: (next: boolean) => void;
  manager: boolean;
  activePageId?: string;
  onOpenCreate: (parentId?: string | null) => Promise<void>;
}) {
  const [expandedKeys, setExpandedKeys] = useState<TreeKey[]>([]);
  const initializedExpandRef = useRef(false);
  const lastAutoExpandedRef = useRef("");

  const { items, byId, branchIds } = useMemo(
    () => buildTree(entries ?? []),
    [entries],
  );

  useEffect(() => {
    if (initializedExpandRef.current || !entries || entries.length === 0) return;
    initializedExpandRef.current = true;
    if (branchIds.length > 0) {
      setExpandedKeys(branchIds);
    }
  }, [entries, branchIds]);

  useEffect(() => {
    if (!activePageId || !byId.has(activePageId)) return;
    const ancestors = collectAncestors(byId, activePageId).map((entry) => entry.id);
    const signature = `${activePageId}:${ancestors.join(",")}`;
    if (signature === lastAutoExpandedRef.current) return;
    lastAutoExpandedRef.current = signature;
    if (!ancestors.length) return;
    setExpandedKeys((current) => {
      const merged = new Set(current);
      let changed = false;
      for (const id of ancestors) {
        if (!merged.has(id)) {
          merged.add(id);
          changed = true;
        }
      }
      return changed ? Array.from(merged) : current;
    });
  }, [activePageId, byId]);

  const searching = query.trim().length > 0;

  return (
    <div className="lt-wiki-sidebar">
      <div className="lt-wiki-sidebar-header">
        <div className="lt-wiki-sidebar-toolbar">
          <Input
            aria-label="搜索 Wiki"
            placeholder="搜索标题或正文"
            maxLength={200}
            value={query}
            onChange={(e) => onQueryChange(e.target.value)}
          />
          {manager && (
            <Button
              iconOnly
              aria-label="新建页面"
              title="新建页面"
              onClick={() => void onOpenCreate(null)}
            >
              <Icon icon={Plus} />
            </Button>
          )}
        </div>
        {manager && (
          <Checkbox
            label="显示已归档页面"
            checked={archived}
            onCheckedChange={onArchivedChange}
          />
        )}
      </div>

      <div className="lt-wiki-sidebar-body">
        {error && (
          <div className="lt-wiki-sidebar-status">
            <Alert tone="error" title={error} />
          </div>
        )}
        {!entries && loading ? (
          <div className="lt-wiki-sidebar-status">
            <Spinner label="加载目录" />
          </div>
        ) : entries && entries.length > 0 ? (
          searching ? (
            <ul className="lt-wiki-search-list" aria-label="Wiki 搜索结果">
              {entries.map((entry) => (
                <li key={entry.id}>
                  <button
                    type="button"
                    className="lt-wiki-search-item"
                    aria-current={
                      activePageId === entry.id ? "page" : undefined
                    }
                    onClick={() => {
                      if (entry.id !== activePageId) {
                        navigate("/wiki/pages/" + entry.id);
                      }
                    }}
                  >
                    <span className="lt-wiki-search-item-head">
                      <Text strong ellipsis>
                        {entry.title}
                      </Text>
                      {manager && entry.state !== "published" && (
                        <Tag
                          size="sm"
                          tone={entry.state === "draft" ? "warning" : undefined}
                        >
                          {states[entry.state]}
                        </Tag>
                      )}
                    </span>
                    {entry.snippet && (
                      <p className="lt-wiki-search-snippet">{entry.snippet}</p>
                    )}
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <Tree
              label="团队 Wiki 目录"
              directory
              expandIconOnHover
              expandAction={false}
              items={items}
              selectedKeys={activePageId ? [activePageId] : []}
              expandedKeys={expandedKeys}
              onExpand={(keys) => setExpandedKeys(keys)}
              onSelect={(_keys, info) => {
                const targetId = String(info.node.id);
                if (targetId !== activePageId) {
                  navigate("/wiki/pages/" + targetId);
                }
              }}
              endContent={
                manager
                  ? ({ node }) => {
                      const entry = byId.get(String(node.id));
                      if (!entry || entry.state === "published") return null;
                      return (
                        <Tag
                          size="sm"
                          tone={entry.state === "draft" ? "warning" : undefined}
                        >
                          {states[entry.state]}
                        </Tag>
                      );
                    }
                  : undefined
              }
              actions={
                manager
                  ? ({ node }) => {
                      const entry = byId.get(String(node.id));
                      if (!entry || entry.state === "archived") return null;
                      return {
                        visibility: "hover",
                        content: (
                          <Button
                            size="sm"
                            variant="ghost"
                            iconOnly
                            aria-label={`在「${entry.title}」下新建子页面`}
                            title="新建子页面"
                            onClick={() => void onOpenCreate(entry.id)}
                          >
                            <Icon icon={Plus} size="sm" />
                          </Button>
                        ),
                      };
                    }
                  : undefined
              }
            />
          )
        ) : !error ? (
          <div className="lt-wiki-sidebar-status">
            <Empty title={searching ? "没有匹配的页面" : "暂无页面"} />
          </div>
        ) : null}
      </div>
    </div>
  );
}

export function WikiEmptyState() {
  const workspace = useWikiWorkspace();

  const hasWorkspace = Boolean(workspace);
  const entries = workspace?.entries;
  const loading = workspace?.loading ?? false;
  const error = workspace?.error ?? "";
  const query = workspace?.query ?? "";
  const manager = workspace?.manager ?? false;
  const firstEntryId = workspace?.firstEntryId;

  useEffect(() => {
    if (hasWorkspace && !error && !loading && !query.trim() && firstEntryId) {
      navigate("/wiki/pages/" + firstEntryId, { replace: true });
    }
  }, [hasWorkspace, error, loading, query, firstEntryId]);

  if (!workspace) {
    return (
      <div className="lt-wiki-empty">
        <Empty title="暂无页面" />
      </div>
    );
  }

  if (error) {
    return <Alert tone="error" title={error} />;
  }

  if (loading || (!query.trim() && firstEntryId)) {
    return (
      <div className="lt-wiki-empty">
        <Spinner label="加载目录" />
      </div>
    );
  }

  if (query.trim()) {
    return (
      <div className="lt-wiki-empty">
        <Empty
          title={
            entries && entries.length > 0 ? "选择左侧搜索结果" : "没有匹配的页面"
          }
        />
      </div>
    );
  }

  return (
    <div className="lt-wiki-empty">
      <Empty
        title="暂无页面"
        action={
          manager && workspace ? (
            <Button onClick={() => void workspace.openCreate(null)}>
              新建页面
            </Button>
          ) : undefined
        }
      />
    </div>
  );
}
