import { useEffect, useId, useState, type FormEvent } from "react";
import { Alert, Button, Dialog, Form, Input, Select, Spinner, useToast } from "@bixlab/mtone";
import type { components, operations } from "@labtrack/api-client";
import { api, errorCode, errorMessage, KIND_LABELS, originHeader } from "../../lib/api";
import { listContributorCandidates } from "../people/queries";

type Book = components["schemas"]["Book"];
type BookKind = Book["kind"];
type Contributor = components["schemas"]["ContributorCandidate"];
type BookInput = operations["createBook"]["requestBody"]["content"]["application/json"];

export const bookKindLabels: Record<BookKind, string> = {
  monograph: "专著",
  textbook: "教材",
};

export const bookKindOptions: readonly { value: BookKind; label: string }[] = [
  { value: "monograph", label: bookKindLabels.monograph },
  { value: "textbook", label: bookKindLabels.textbook },
];

export function BookDialog({ book, close, saved, refresh }: {
  book?: Book;
  close: () => void;
  saved: (book: Book) => void;
  refresh?: () => void;
}) {
  const formId = useId();
  const toast = useToast();
  const [kind, setKind] = useState<BookKind>(book?.kind ?? "monograph");
  const [title, setTitle] = useState(book?.title ?? "");
  const [publisher, setPublisher] = useState(book?.publisher ?? "");
  const [publicationMonth, setPublicationMonth] = useState(book?.publicationMonth ?? "");
  const [isbn, setIsbn] = useState(book?.isbn ?? "");
  const [authorIds, setAuthorIds] = useState(book?.authors.map(({ id }) => id) ?? []);
  const [candidates, setCandidates] = useState<Contributor[]>();
  const [candidateError, setCandidateError] = useState("");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [stale, setStale] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    void listContributorCandidates(signal).then((result) => {
      if (signal.aborted) return;
      if (result.data) setCandidates(result.data);
      else setCandidateError(errorMessage(result.error, "无法读取人员档案"));
    }).catch(() => {
      if (!signal.aborted) setCandidateError("无法读取人员档案");
    });
    return () => controller.abort();
  }, []);

  const choices = (candidates ?? []).map((person) => ({
    value: person.id,
    label: [person.name, KIND_LABELS[person.kind], person.affiliation].filter(Boolean).join(" · "),
  }));
  const seen = new Set<string>();
  const repeated = new Set<string>();
  for (const { label } of choices) {
    if (seen.has(label)) repeated.add(label);
    seen.add(label);
  }
  const options = choices.map(({ value, label }) => ({
    value,
    label: repeated.has(label) ? `${label} · ${value}` : label,
  }));
  const byId = new Map(options.map(({ value, label }) => [value, label]));

  function move(index: number, direction: -1 | 1) {
    setAuthorIds((current) => {
      const reordered = [...current];
      [reordered[index], reordered[index + direction]] = [reordered[index + direction], reordered[index]];
      return reordered;
    });
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (saving || stale || !candidates) return;
    if (!title.trim() || !publisher.trim() || authorIds.length === 0) {
      setError("请填写题名、出版社并添加至少一位作者");
      return;
    }
    setError("");
    setSaving(true);
    const body: BookInput = {
      kind,
      title: title.trim(),
      publisher: publisher.trim(),
      publicationMonth: publicationMonth || null,
      isbn: book && isbn === (book.isbn ?? "") ? undefined : isbn.trim() || null,
      authorIds,
    };
    const header = originHeader();
    try {
      const result = book ? await api.PUT("/api/books/{bookId}", {
        params: { path: { bookId: book.id }, header },
        body: { ...body, version: book.version },
      }) : await api.POST("/api/books", { params: { header }, body });
      if (result.data) {
        toast.success({ title: "著作已保存" });
        saved(result.data);
      } else if (errorCode(result.error) === "STALE_VERSION") {
        setStale(true);
        setError("著作已更新，请关闭后重新编辑");
        refresh?.();
      } else {
        setError(errorMessage(result.error));
      }
    } catch {
      setError("保存失败，请稍后重试");
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog
      open
      title={book ? "编辑著作" : "登记著作"}
      onOpenChange={(open) => { if (!open && !saving) close(); }}
      footer={
        <div className="lt-row">
          <Button variant="ghost" disabled={saving} onClick={close}>取消</Button>
          <Button type="submit" form={formId} tone="accent" variant="solid" loading={saving} disabled={stale || !candidates}>
            保存
          </Button>
        </div>
      }
    >
      <Form id={formId} className="lt-stack" onSubmit={submit}>
        {error && <Alert tone="error" title={error} />}
        <Form.Item label="题名" required>
          <Input aria-label="题名" maxLength={200} value={title} onChange={(event) => setTitle(event.target.value)} required />
        </Form.Item>
        <Form.Item label="出版社" required>
          <Input aria-label="出版社" maxLength={200} value={publisher} onChange={(event) => setPublisher(event.target.value)} required />
        </Form.Item>
        <div className="lt-form-grid">
          <Form.Item label="类型" required>
            <Select label="类型" required value={kind} options={[...bookKindOptions]} onValueChange={(value) => {
              if (value === "monograph" || value === "textbook") setKind(value);
            }} />
          </Form.Item>
          <Form.Item label="出版年月">
            <Input aria-label="出版年月" type="month" value={publicationMonth} onChange={(event) => setPublicationMonth(event.target.value)} />
          </Form.Item>
        </div>
        <Form.Item label="ISBN">
          <Input aria-label="ISBN" maxLength={32} value={isbn} onChange={(event) => setIsbn(event.target.value)} />
        </Form.Item>
        {candidateError ? <Alert tone="error" title={candidateError} /> : !candidates ? <Spinner label="加载人员档案" /> : (
          <>
            <Form.Item label="署名作者">
              <Select label="添加作者" placeholder="添加作者" searchable value={null}
                options={options.filter(({ value }) => !authorIds.includes(value))}
                onValueChange={(id) => { if (id) setAuthorIds((current) => [...current, id]); }} />
            </Form.Item>
            {authorIds.length > 0 && (
              <ol>
                {authorIds.map((id, index) => (
                  <li key={id}>
                    <div className="lt-row">
                      <span>{byId.get(id)}</span>
                      <Button type="button" size="sm" variant="ghost" disabled={index === 0}
                        aria-label={`上移 ${byId.get(id)}`} onClick={() => move(index, -1)}>上移</Button>
                      <Button type="button" size="sm" variant="ghost" disabled={index === authorIds.length - 1}
                        aria-label={`下移 ${byId.get(id)}`} onClick={() => move(index, 1)}>下移</Button>
                      <Button type="button" size="sm" variant="ghost" aria-label={`移除 ${byId.get(id)}`}
                        onClick={() => setAuthorIds((current) => current.filter((author) => author !== id))}>移除</Button>
                    </div>
                  </li>
                ))}
              </ol>
            )}
          </>
        )}
      </Form>
    </Dialog>
  );
}
