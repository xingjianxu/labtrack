import { useEffect, useState } from "react";
import {
  Alert, Button, Card, Dialog, Empty, Form, Popconfirm, Select, Spinner, useToast,
} from "@bixlab/mtone";
import { PageLink as Link } from "../../lib/page-link";
import type { components } from "@labtrack/api-client";
import { api, errorMessage, originHeader } from "../../lib/api";
import { canUseTopics } from "../../lib/route-access";
import { useSession } from "../auth/session";
import { listProjects } from "../results/queries";

type ResultKind = components["schemas"]["ResultKind"];
type ResultLink = components["schemas"]["ResultLink"];
type ResultTopic = components["schemas"]["ResultTopic"];

const kindLabels: Record<ResultKind, string> = { publication: "论文", project: "项目" };
const kindOptions = Object.entries(kindLabels).map(([value, label]) => ({ value, label }));
const resultPaths: Record<ResultKind, string> = { publication: "/publications", project: "/projects" };

function groupByLabel<T>(results: T[], labelFor: (result: T) => string) {
  const groups = new Map<string, T[]>();
  for (const result of results) {
    const label = labelFor(result);
    const group = groups.get(label);
    if (group) group.push(result);
    else groups.set(label, [result]);
  }
  return groups;
}

function distinctIdPrefix(id: string, ids: string[]) {
  let length = 6;
  while (length < id.length && ids.some((other) => other !== id && other.startsWith(id.slice(0, length)))) {
    length++;
  }
  return id.slice(0, length);
}

function linkedResultLabel(link: ResultLink, sameTitle: ResultLink[]) {
  if (sameTitle.length < 2) return link.title;
  const sameKind = sameTitle.filter(({ kind }) => kind === link.kind);
  const kind = kindLabels[link.kind];
  if (sameKind.length === 1) return `${link.title}（${kind}）`;
  const prefix = distinctIdPrefix(link.recordId, sameKind.map(({ recordId }) => recordId));
  return `${link.title}（${kind} · ${prefix}）`;
}

export function TopicResults({ topicId, advisor }: { topicId: string; advisor: boolean }) {
  const [links, setLinks] = useState<ResultLink[]>();
  const [error, setError] = useState("");
  const [revision, setRevision] = useState(0);
  const [adding, setAdding] = useState(false);
  const toast = useToast();

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    void api.GET("/api/topics/{topicId}/results", { params: { path: { topicId } }, signal })
      .then(({ data, error }) => {
        if (signal.aborted) return;
        setLinks(data);
        setError(data ? "" : errorMessage(error, "无法读取关联成果"));
      })
      .catch(() => {
        if (!signal.aborted) setError("无法读取关联成果");
      });
    return () => controller.abort();
  }, [topicId, revision]);

  async function unlink(linkId: string) {
    const result = await api.DELETE("/api/topics/{topicId}/results/{linkId}", {
      params: { path: { topicId, linkId }, header: originHeader() },
    });
    if (result.response.status !== 204) throw new Error(errorMessage(result.error, "无法解除关联"));
    setLinks((current) => current?.filter((link) => link.id !== linkId));
    setRevision((current) => current + 1);
    toast.success({ title: "已解除关联" });
  }

  const titleGroups = groupByLabel(links ?? [], ({ title }) => title);
  return <Card role="region" aria-label="关联成果" title="关联成果" actions={advisor && links
    ? [<Button key="add" onClick={() => setAdding(true)}>关联成果</Button>]
    : undefined}>
    {error ? <Alert tone="error" title={error} />
      : !links ? <Spinner label="加载关联成果" />
      : links.length === 0 ? <Empty title="暂无关联成果" />
      : <ul className="lt-stack">
        {links.map((link) => {
          const label = linkedResultLabel(link, titleGroups.get(link.title) ?? []);
          return <li key={link.id} className="lt-row">
            <Link href={`${resultPaths[link.kind]}/${link.recordId}`}>{label}</Link>
            {advisor && <Popconfirm title={`解除与「${label}」的关联？`} okText="确认解除"
              onConfirm={() => unlink(link.id)}
              trigger={<Button variant="ghost" size="sm" aria-label={`解除关联 ${label}`}>解除关联</Button>} />}
          </li>;
        })}
      </ul>}
    {adding && links && <LinkResultDialog topicId={topicId} links={links}
      close={() => setAdding(false)}
      saved={() => {
        setAdding(false);
        setRevision((current) => current + 1);
        toast.success({ title: "已关联成果" });
      }} />}
  </Card>;
}

type Candidate = { value: string; label: string };

async function resultOptions(kind: ResultKind, signal: AbortSignal): Promise<Candidate[]> {
  if (kind === "project") {
    const { data, error } = await listProjects({ signal });
    if (!data) throw new Error(errorMessage(error, "无法读取项目"));
    return data.map(({ id, title }) => ({ value: id, label: title }));
  }
  const [ledger, drafts] = await Promise.all([
    api.GET("/api/publications", { params: { query: { view: "ledger" } }, signal }),
    api.GET("/api/publications", { params: { query: { view: "drafts" } }, signal }),
  ]);
  if (!ledger.data || !drafts.data) {
    throw new Error(errorMessage(ledger.error ?? drafts.error, "无法读取论文"));
  }
  return [...ledger.data, ...drafts.data].map(({ id, title, status }) => ({
    value: id, label: status === "draft" ? `${title}（草稿）` : title,
  }));
}

function LinkResultDialog({ topicId, links, close, saved }: {
  topicId: string;
  links: ResultLink[];
  close: () => void;
  saved: () => void;
}) {
  const [kind, setKind] = useState<ResultKind>("publication");
  const [recordId, setRecordId] = useState<string | null>(null);
  const [candidates, setCandidates] = useState<Candidate[]>();
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    void resultOptions(kind, controller.signal).then((options) => {
      if (!controller.signal.aborted) setCandidates(options);
    }).catch((failure) => {
      if (!controller.signal.aborted) setError(errorMessage(failure, "无法读取成果"));
    });
    return () => controller.abort();
  }, [kind]);

  async function submit() {
    if (!recordId || saving) return;
    setSaving(true);
    setError("");
    try {
      const result = await api.POST("/api/topics/{topicId}/results", {
        params: { path: { topicId }, header: originHeader() },
        body: { kind, recordId },
      });
      if (!result.data) throw new Error(errorMessage(result.error, "无法关联成果"));
      saved();
    } catch (failure) {
      setError(errorMessage(failure, "无法关联成果"));
    } finally {
      setSaving(false);
    }
  }

  const linked = new Set(links.filter((link) => link.kind === kind).map((link) => link.recordId));
  const available = candidates?.filter(({ value }) => !linked.has(value)) ?? [];
  const labelGroups = groupByLabel(available, ({ label }) => label);
  const options = available.map((candidate) => {
    const { value, label } = candidate;
    const sameLabel = labelGroups.get(label) ?? [];
    if (sameLabel.length < 2) return candidate;
    const prefix = distinctIdPrefix(value, sameLabel.map(({ value }) => value));
    return { value, label: `${label}（${prefix}）` };
  });
  return <Dialog open title="关联成果" onOpenChange={(open) => { if (!open && !saving) close(); }}
    footer={<div className="lt-row">
      <Button variant="ghost" disabled={saving} onClick={close}>取消</Button>
      <Button tone="accent" loading={saving} disabled={!recordId} onClick={() => void submit()}>关联</Button>
    </div>}>
    <div className="lt-stack">
      {error && <Alert tone="error" title={error} />}
      <Form.Item label="成果类型" required>
        <Select label="成果类型" options={kindOptions} value={kind} disabled={saving}
          onValueChange={(value) => {
            if ((value === "publication" || value === "project") && value !== kind) {
              setKind(value);
              setCandidates(undefined);
              setRecordId(null);
              setError("");
            }
          }} />
      </Form.Item>
      <Form.Item label="成果" required>
        <Select label="成果" searchable value={recordId} options={options}
          placeholder={!candidates && !error ? "加载成果" : "选择成果"}
          disabled={saving || !candidates} onValueChange={setRecordId} />
      </Form.Item>
    </div>
  </Dialog>;
}

export function ResultTopics({ kind, recordId }: { kind: ResultKind; recordId: string }) {
  const { session } = useSession();
  const canReadTopics = canUseTopics(session);
  const [topics, setTopics] = useState<ResultTopic[]>();
  const [error, setError] = useState("");

  useEffect(() => {
    if (!canReadTopics) return;
    const controller = new AbortController();
    const { signal } = controller;
    void api.GET("/api/research/result-topics", { params: { query: { kind, recordId } }, signal })
      .then(({ data, error }) => {
        if (signal.aborted) return;
        setTopics(data);
        setError(data ? "" : errorMessage(error, "无法读取关联课题"));
      })
      .catch(() => {
        if (!signal.aborted) setError("无法读取关联课题");
      });
    return () => controller.abort();
  }, [canReadTopics, kind, recordId]);

  if (!canReadTopics) return null;
  return <Card role="region" aria-label="关联课题" title="关联课题">
    {error ? <Alert tone="error" title={error} />
      : !topics ? <Spinner label="加载关联课题" />
      : topics.length === 0 ? <Empty title="暂无关联课题" />
      : <ul className="lt-stack">
        {topics.map((topic) => <li key={topic.id}><Link href={`/topics/${topic.id}`}>{topic.title}</Link></li>)}
      </ul>}
  </Card>;
}
