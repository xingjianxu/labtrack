import { Fragment, useCallback, useEffect, useRef, useState } from "react";
import {
  Alert,
  Button,
  Card,
  DataList,
  Empty,
  InlineList,
  PageLayout,
  PropertyItem,
  PropertyList,
  Select,
  Spinner,
  Table,
  Tag,
  Text,
  Toolbar,
} from "@bixlab/mtone";
import { PageLink as Link } from "../../lib/page-link";
import type { components } from "@labtrack/api-client";
import { api, errorMessage } from "../../lib/api";
import { useSession } from "../auth/session";
import { navigate } from "../../lib/navigation";
import { StudentProfileCard } from "../people/StudentDirectory";
import { canManageResults } from "./access";
import { BookDialog, bookKindLabels, bookKindOptions } from "./BookDialog";
import { ResultMaterials } from "./ResultMaterials";
import { bookPurposes } from "./material-purposes";
import { useDetailBreadcrumb } from "../../layout/breadcrumbs";
import { LEDGER_PAGE_SIZE, ledgerWindow } from "./queries";
import { useLedgerLocation, useLedgerPageBounds } from "./ledger-location";

type Book = components["schemas"]["Book"];
type BookKind = Book["kind"];

const SEARCH_DEBOUNCE_MS = 150;
const SEARCH_LENGTH_LIMIT = 200;
const bookKindTones = { monograph: undefined, textbook: "info" } as const;

function useBooks({ authorId, kind, q, limit, offset }: {
  authorId?: string; kind?: BookKind; q?: string; limit?: number; offset?: number;
}) {
  const [result, setResult] = useState<{
    authorId?: string;
    kind?: BookKind;
    q?: string;
    limit?: number;
    offset?: number;
    rows?: Book[];
    total?: number;
    error?: string;
  }>();

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    setResult(undefined);
    void api
      .GET("/api/books", { params: { query: { authorId, kind, q, limit, offset } }, signal })
      .then((response) => {
        if (signal.aborted) return;
        if (response.data) setResult({
          authorId, kind, q, limit, offset, rows: response.data,
          total: Number(response.response.headers.get("X-Total-Count") ?? response.data.length),
        });
        else setResult({ authorId, kind, q, limit, offset, error: errorMessage(response.error, "无法读取著作") });
      })
      .catch(() => {
        if (!signal.aborted) setResult({ authorId, kind, q, limit, offset, error: "无法读取著作" });
      });
    return () => controller.abort();
  }, [authorId, kind, q, limit, offset]);

  return result && result.authorId === authorId && result.kind === kind && result.q === q
    && result.limit === limit && result.offset === offset ? result : undefined;
}

function BookTable({ authorId }: { authorId: string }) {
  const { rows: books, error } = useBooks({ authorId }) ?? {};

  if (error) return <Alert title={error} tone="error" />;
  if (!books) return <Spinner label="加载著作" />;
  if (books.length === 0) return <Empty title="暂无著作" />;
  return (
    <div className="lt-table-wrap">
      <Table highlightOnHover>
        <thead><tr><th>题名</th><th>类型</th><th>署名作者</th><th>出版社</th><th>出版年月</th></tr></thead>
        <tbody>
          {books.map((book) => (
            <tr key={book.id}>
              <td><Link href={`/books/${book.id}`}>{book.title}</Link></td>
              <td>{bookKindLabels[book.kind]}</td>
              <td>
                {book.authors.map(({ id, name }, index) => (
                  <Fragment key={id}>
                    {index > 0 && "、"}
                    <StudentProfileCard personId={id} name={name} />
                  </Fragment>
                ))}
              </td>
              <td>{book.publisher}</td>
              <td>{book.publicationMonth ?? "—"}</td>
            </tr>
          ))}
        </tbody>
      </Table>
    </div>
  );
}

export function AuthoredBooks({ personId }: { personId: string }) {
  return <Card title="署名著作"><BookTable authorId={personId} /></Card>;
}

export function BooksPage() {
  const { session } = useSession();
  const manager = canManageResults(session?.effective);
  const { filters, page, change, setPage } = useLedgerLocation();
  const query = filters.get("q") ?? undefined;
  const kindParam = filters.get("kind");
  const kind = kindParam === "monograph" || kindParam === "textbook" ? kindParam : undefined;
  const [search, setSearch] = useState(query ?? "");
  const [creating, setCreating] = useState(false);
  const result = useBooks({ kind, q: query, ...ledgerWindow(page) });
  const hasFilters = Boolean(query || kind);
  useLedgerPageBounds(page, result?.total, setPage);

  useEffect(() => {
    const nextQuery = search.trim() || undefined;
    if (nextQuery === query) return;
    const commitSearch = () => change({ q: nextQuery });
    if (!nextQuery) {
      commitSearch();
      return;
    }
    const timer = window.setTimeout(commitSearch, SEARCH_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [search, query, change]);

  return (
    <PageLayout title="著作台账" bordered={false}>
      <DataList
        className="lt-book-ledger"
        items={result?.rows ?? []}
        getKey={(book) => book.id}
        getLabel={(book) => book.title}
        loading={!result}
        empty={result?.error ? (
          <Alert tone="error" title={result.error} />
        ) : (
          <Empty title={hasFilters ? "没有符合筛选条件的著作" : "暂无著作"} />
        )}
        search={{
          value: search,
          onChange: (value) => setSearch([...value].slice(0, SEARCH_LENGTH_LIMIT).join("")),
        }}
        pagination={result?.total === undefined ? undefined : {
          mode: "remote", page, pageSize: LEDGER_PAGE_SIZE, total: result.total, onPageChange: setPage,
        }}
        toolbar={
          <Toolbar
            aria-label="著作台账操作"
            controlStyle="default"
            search={<DataList.Search label="搜索题名或出版社" placeholder="搜索题名或出版社" />}
            start={
              <Select
                label="著作类型"
                placeholder="全部类型"
                clearable
                value={kind ?? null}
                onValueChange={(value) => change({ kind: value })}
                options={[...bookKindOptions]}
              />
            }
            end={manager && (
              <Button tone="accent" variant="solid" onClick={() => setCreating(true)}>
                登记著作
              </Button>
            )}
          />
        }
        renderItem={(book) => (
          <DataList.Item
            title={
              <Link href={`/books/${book.id}`}>
                <Text style={{ color: "var(--mt-text)", fontWeight: "normal" }}>{book.title}</Text>
              </Link>
            }
            meta={
              <InlineList>
                <span>
                  {book.authors.map(({ id, name }, index) => (
                    <Fragment key={id}>
                      {index > 0 && "、"}
                      <StudentProfileCard personId={id} name={name} />
                    </Fragment>
                  ))}
                </span>
                <span>{book.publisher}</span>
                {book.publicationMonth && (
                  <time dateTime={book.publicationMonth}>{book.publicationMonth}</time>
                )}
              </InlineList>
            }
            trailing={<Tag tone={bookKindTones[book.kind]}>{bookKindLabels[book.kind]}</Tag>}
          />
        )}
      />
      {creating && <BookDialog close={() => setCreating(false)} saved={({ id }) => navigate(`/books/${id}`)} />}
    </PageLayout>
  );
}

export function BookDetailPage({ bookId }: { bookId: string }) {
  const [book, setBook] = useState<Book>();
  const [editing, setEditing] = useState<Book>();
  const [error, setError] = useState("");
  const pending = useRef<AbortController>(null);

  const load = useCallback(async () => {
    pending.current?.abort();
    const controller = new AbortController();
    pending.current = controller;
    const { signal } = controller;
    setError("");
    try {
      const result = await api.GET("/api/books/{bookId}", { params: { path: { bookId } }, signal });
      if (signal.aborted) return;
      setBook(result.data);
      if (!result.data) setError(errorMessage(result.error, "无法读取著作"));
    } catch {
      if (signal.aborted) return;
      setBook(undefined);
      setError("无法读取著作");
    }
  }, [bookId]);

  useEffect(() => {
    void load();
    return () => pending.current?.abort();
  }, [load]);

  useDetailBreadcrumb(book?.title);
  return (
    <PageLayout title={book?.title ?? "著作详情"} bordered={false}
      actions={book?.canManage && <Button variant="outline" onClick={() => setEditing(book)}>编辑著作</Button>}
    >
      {error ? <Alert title={error} tone="error" /> : !book ? <Spinner label="加载著作" /> : (
        <div className="lt-stack">
          <Card>
            <PropertyList>
              <PropertyItem label="类型">{bookKindLabels[book.kind]}</PropertyItem>
              <PropertyItem label="出版社">{book.publisher}</PropertyItem>
              <PropertyItem label="出版年月">{book.publicationMonth ?? "—"}</PropertyItem>
              {book.isbn && <PropertyItem label="ISBN">{book.isbn}</PropertyItem>}
              <PropertyItem label="署名作者">
                <ol>
                  {book.authors.map(({ id, name }) => (
                    <li key={id}>
                      <StudentProfileCard personId={id} name={name} />
                    </li>
                  ))}
                </ol>
              </PropertyItem>
            </PropertyList>
          </Card>
          {book.materials && (
            <ResultMaterials domain="book" ownerId={book.id} purposes={bookPurposes}
              files={book.materials} editable={book.canManage} refresh={load} />
          )}
        </div>
      )}
      {editing && book?.canManage && (
        <BookDialog book={editing} close={() => setEditing(undefined)} refresh={load}
          saved={() => { setEditing(undefined); void load(); }} />
      )}
    </PageLayout>
  );
}
