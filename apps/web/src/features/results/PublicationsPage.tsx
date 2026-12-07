import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Alert,
  Button,
  Card,
  DataList,
  DatePicker,
  Empty,
  InlineList,
  Link,
  PageLayout,
  Popconfirm,
  PropertyItem,
  PropertyList,
  Select,
  Spinner,
  Table,
  Tag,
  Text,
  Toolbar,
  useToast,
  type DatePickerRange,
} from "@bixlab/mtone";
import type { components, paths } from "@labtrack/api-client";
import { api, errorCode, errorMessage, KIND_LABELS, originHeader } from "../../lib/api";
import { useSession } from "../auth/session";
import { listContributorCandidates } from "../people/queries";
import { navigate } from "../../lib/navigation";
import { canManageResults } from "./access";
import { PUBLICATION_LANGUAGE_LABELS, PublicationDialog, type Paper } from "./PublicationDialog";
import { normalizeDoiUrl } from "./apa-citation";
import { ResultMaterials } from "./ResultMaterials";
import { publicationPurposes } from "./material-purposes";
import { useVenueList, venueKindLabels } from "./venues";
import { useDetailBreadcrumb } from "../../layout/breadcrumbs";

const labels = { draft: "草稿", accepted: "已录用", published: "已发表" };
type PublicationQuery = NonNullable<paths["/api/publications"]["get"]["parameters"]["query"]>;
type View = NonNullable<PublicationQuery["view"]>;
type AuthorMode = NonNullable<PublicationQuery["authorMode"]>;
type Summary = components["schemas"]["PublicationSummary"];
type Candidate = components["schemas"]["ContributorCandidate"];
const SEARCH_DEBOUNCE_MS = 150;
const SEARCH_LENGTH_LIMIT = 200;

const statusTones = { draft: undefined, accepted: "info", published: "success" } as const;

function usePublications({
  view = "ledger", authorId, authorMode, monthFrom, monthTo, venueId, q,
}: PublicationQuery) {
  const filters = useMemo(() => ({
    view, authorId, authorMode, monthFrom, monthTo, venueId, q,
  }), [view, authorId, authorMode, monthFrom, monthTo, venueId, q]);
  const [result, setResult] = useState<{
    filters: PublicationQuery;
    rows?: Summary[];
    error?: string;
  }>();
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    void api
      .GET("/api/publications", { params: { query: filters }, signal })
      .then((response) => {
        if (signal.aborted) return;
        if (response.data) setResult({ filters, rows: response.data });
        else setResult({ filters, error: errorMessage(response.error) });
      })
      .catch(() => {
        if (!signal.aborted) setResult({ filters, error: "无法读取论文" });
      });
    return () => controller.abort();
  }, [filters]);
  return result?.filters === filters ? result : undefined;
}

function AuthorPaperList({ authorId }: { authorId: string }) {
  const { rows, error } = usePublications({ authorId }) ?? {};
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
      <AuthorPaperList authorId={authorId} />
    </Card>
  );
}

export function PublicationsPage() {
  const { session } = useSession();
  const actor = session?.effective;
  const manager = canManageResults(actor);
  const writer = manager || actor?.kind === "student";
  const [selectedView, setView] = useState<View>("ledger");
  const [people, setPeople] = useState<Candidate[]>();
  const [peopleError, setPeopleError] = useState("");
  const [authorId, setAuthorId] = useState<string | null>(null);
  const [authorMode, setAuthorMode] = useState<AuthorMode>("first_or_corresponding");
  const [dateRange, setDateRange] = useState<DatePickerRange | null>(null);
  const [venueId, setVenueId] = useState<string | null>(null);
  const venues = useVenueList();
  const [search, setSearch] = useState("");
  const [query, setQuery] = useState<string>();
  const [page, setPage] = useState(1);
  const [creating, setCreating] = useState(false);
  const view = writer ? selectedView : "ledger";
  const result = usePublications({
    view,
    q: query,
    authorId: authorId ?? undefined,
    authorMode: authorId ? authorMode : undefined,
    monthFrom: dateRange?.[0].slice(0, 7),
    monthTo: dateRange?.[1].slice(0, 7),
    venueId: venueId ?? undefined,
  });
  const hasFilters = query || authorId || dateRange || venueId;

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    void listContributorCandidates(signal).then((response) => {
      if (signal.aborted) return;
      if (response.data) setPeople(response.data);
      else setPeopleError(errorMessage(response.error, "无法读取人员"));
    }).catch(() => {
      if (!signal.aborted) setPeopleError("无法读取人员");
    });
    return () => controller.abort();
  }, []);

  const peopleOptions = useMemo(() => {
    const counts = new Map<string, number>();
    for (const { name } of people ?? []) counts.set(name, (counts.get(name) ?? 0) + 1);
    return (people ?? []).map(({ id, name, kind }) => ({
      value: id,
      label: counts.get(name) === 1 ? name : `${name}（${KIND_LABELS[kind]} · ${id.slice(0, 6)}）`,
    }));
  }, [people]);

  useEffect(() => {
    const nextQuery = search.trim() || undefined;
    if (nextQuery === query) return;
    const commitSearch = () => {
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

  return (
    <PageLayout title="论文台账" bordered={false}>
      <DataList
        className="lt-publication-ledger"
        items={result?.rows ?? []}
        getKey={(paper) => paper.id}
        loading={!result}
        empty={result?.error ? (
          <Alert tone="error" title={result.error} />
        ) : (
          <Empty title={hasFilters ? "没有符合搜索条件的论文" : "暂无论文"} />
        )}
        search={{
          value: search,
          onChange: (value) => setSearch([...value].slice(0, SEARCH_LENGTH_LIMIT).join("")),
        }}
        pagination={result?.rows && { page, pageSize: 10, onPageChange: setPage }}
        toolbar={
          <>
            <Toolbar
              aria-label="论文台账操作"
              controlStyle="default"
              search={<DataList.Search label="搜索论文名称" placeholder="搜索论文名称" />}
              start={
                <>
                  {writer && (
                    <Select
                      label="论文范围"
                      value={view}
                      onValueChange={(value) => {
                        setView(value === "drafts" ? "drafts" : "ledger");
                        setPage(1);
                      }}
                      options={[
                        { value: "ledger", label: "录用/发表" },
                        { value: "drafts", label: "草稿" },
                      ]}
                    />
                  )}
                  <Select
                    className="lt-publication-person-filter"
                    label="人员"
                    placeholder="人员"
                    value={authorId}
                    options={peopleOptions}
                    disabled={!people}
                    searchable
                    clearable
                    onValueChange={(value) => {
                      setAuthorId(value);
                      setPage(1);
                    }}
                  />
                  <Select
                    label="署名模式"
                    value={authorMode}
                    disabled={!authorId}
                    options={[
                      { value: "first_or_corresponding", label: "一作或通讯" },
                      { value: "all", label: "所有" },
                    ]}
                    onValueChange={(value) => {
                      setAuthorMode(value === "all" ? "all" : "first_or_corresponding");
                      setPage(1);
                    }}
                  />
                  <DatePicker
                    className="lt-publication-date-filter"
                    label="发表年月"
                    mode="range"
                    precision="month"
                    value={dateRange}
                    onValueChange={(value) => {
                      setDateRange(value);
                      setPage(1);
                    }}
                  />
                  <Select
                    className="lt-publication-venue-filter"
                    label="发表刊物"
                    placeholder="发表刊物"
                    value={venueId}
                    disabled={!venues.data}
                    options={(venues.data ?? []).map(({ id, kind, name }) => ({
                      value: id,
                      label: `${name}（${venueKindLabels[kind]}）`,
                    }))}
                    searchable
                    clearable
                    onValueChange={(value) => {
                      setVenueId(value);
                      setPage(1);
                    }}
                  />
                </>
              }
              end={writer && (
                <Button tone="accent" variant="solid" onClick={() => setCreating(true)}>
                  登记论文
                </Button>
              )}
            />
            {peopleError && <Alert tone="error" title={peopleError} />}
            {venues.error && <Alert tone="error" title={venues.error} />}
          </>
        }
        renderItem={(paper) => (
          <div className="lt-publication-row">
            <div className="lt-publication-copy">
              <Link href={`/publications/${paper.id}`}>
                <Text strong>{paper.title}</Text>
              </Link>
              <Text muted className="lt-publication-byline">
                <InlineList>
                  <span>
                    {paper.authors.map((author, index) => (
                      <span key={author.personId}>
                        {index > 0 && "、"}{author.name}
                        {author.corresponding && <sup role="img" aria-label="通讯作者" title="通讯作者">*</sup>}
                      </span>
                    ))}
                  </span>
                  {paper.venueLabel && <span>{paper.venueLabel.toUpperCase()}</span>}
                  {paper.publicationMonth && (
                    <time dateTime={paper.publicationMonth}>{paper.publicationMonth}</time>
                  )}
                </InlineList>
              </Text>
            </div>
            <Tag tone={statusTones[paper.status]}>{labels[paper.status]}</Tag>
          </div>
        )}
      />
      {creating && (
        <PublicationDialog
          close={() => setCreating(false)}
          saved={(p) => navigate(`/publications/${p.id}`)}
        />
      )}
    </PageLayout>
  );
}

type Command = "accept" | "publish" | "deleteDraft";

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
  useDetailBreadcrumb(paper?.title);
  return (
    <PageLayout
      title={paper?.title ?? "论文详情"}
      bordered={false}
      actions={allowed("edit") && (
        <Button disabled={busy} variant="outline" onClick={() => setEditing(paper)}>
          编辑论文
        </Button>
      )}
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
                {paper.language && (
                  <PropertyItem label="论文语种">{PUBLICATION_LANGUAGE_LABELS[paper.language]}</PropertyItem>
                )}
                {paper.volume && <PropertyItem label="卷">{paper.volume}</PropertyItem>}
                {paper.issue && <PropertyItem label="期">{paper.issue}</PropertyItem>}
                {paper.pages && <PropertyItem label="页码">{paper.pages}</PropertyItem>}
                {paper.doi && (
                  <PropertyItem label="DOI">
                    <Link
                      href={normalizeDoiUrl(paper.doi)}
                      target="_blank"
                      rel="noopener noreferrer"
                    >
                      {paper.doi}
                    </Link>
                  </PropertyItem>
                )}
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
