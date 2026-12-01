import { useCallback, useEffect, useRef, useState } from "react";
import { Alert, Button, Card, Empty, Form, Input, Link, PageLayout, PropertyItem, PropertyList, Spinner, Table } from "@bixlab/mtone";
import type { components } from "@labtrack/api-client";
import { api, errorMessage } from "../../api";
import { useSession } from "../../auth";
import { navigate } from "../../router";
import { canManageResults } from "./access";
import { BookDialog } from "./BookDialog";
import { ResultMaterials } from "./ResultMaterials";

type Book = components["schemas"]["Book"];

const materialPurposes = [
  ["cover", "封面"],
  ["back_cover", "封底"],
  ["copyright_page", "版权页"],
  ["contents", "目录"],
  ["first_page", "正文第一页"],
] as const;

function kindLabel(kind: Book["kind"]) {
  return kind === "textbook" ? "教材" : "著作";
}

function BookTable({ authorId, query }: { authorId?: string; query?: string }) {
  const [books, setBooks] = useState<Book[]>();
  const [error, setError] = useState("");

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    setError("");
    setBooks(undefined);
    void api.GET("/api/books", { params: { query: { authorId, q: query || undefined } }, signal }).then((result) => {
      if (signal.aborted) return;
      if (result.data) setBooks(result.data);
      else setError(errorMessage(result.error, "无法读取著作"));
    }).catch(() => {
      if (!signal.aborted) setError("无法读取著作");
    });
    return () => controller.abort();
  }, [authorId, query]);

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
              <td>{kindLabel(book.kind)}</td>
              <td>{book.authors.map(({ name }) => name).join("、")}</td>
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
  return <Card title="著作与教材"><BookTable authorId={personId} /></Card>;
}

export function BooksPage() {
  const { session } = useSession();
  const [search, setSearch] = useState("");
  const [query, setQuery] = useState("");
  const [creating, setCreating] = useState(false);

  return (
    <PageLayout title="著作台账" bordered={false}
      actions={canManageResults(session?.effective) && (
        <Button tone="accent" variant="solid" onClick={() => setCreating(true)}>登记著作</Button>
      )}
    >
      <div className="lt-stack">
        <Form className="lt-row" onSubmit={(event) => { event.preventDefault(); setQuery(search.trim()); }}>
          <Input aria-label="题名或出版社" placeholder="题名或出版社" maxLength={200} value={search}
            onChange={(event) => setSearch(event.target.value)} />
          <Button variant="outline" type="submit">搜索</Button>
        </Form>
        <BookTable query={query} />
      </div>
      {creating && <BookDialog close={() => setCreating(false)} saved={({ id }) => navigate(`/books/${id}`)} />}
    </PageLayout>
  );
}

export function BookDetailPage({ bookId }: { bookId: string }) {
  const { session } = useSession();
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

  const ownOnly = session?.access === "departed_read_only";
  return (
    <PageLayout title={book?.title ?? "著作详情"} bordered={false}
      topbar={ownOnly ? <Link href="/profile">我的资料</Link> : <Link href="/books">著作台账</Link>}
      actions={book?.canManage && <Button variant="outline" onClick={() => setEditing(book)}>编辑著作</Button>}
    >
      {error ? <Alert title={error} tone="error" /> : !book ? <Spinner label="加载著作" /> : (
        <div className="lt-stack">
          <Card>
            <PropertyList>
              <PropertyItem label="类型">{kindLabel(book.kind)}</PropertyItem>
              <PropertyItem label="出版社">{book.publisher}</PropertyItem>
              <PropertyItem label="出版年月">{book.publicationMonth ?? "—"}</PropertyItem>
              <PropertyItem label="署名作者">
                <ol>{book.authors.map(({ id, name }) => <li key={id}>{name}</li>)}</ol>
              </PropertyItem>
            </PropertyList>
          </Card>
          {book.materials && (
            <ResultMaterials domain="book" ownerId={book.id} purposes={materialPurposes}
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
