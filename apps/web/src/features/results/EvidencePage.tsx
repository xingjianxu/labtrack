import { useEffect, useRef, useState, type FormEvent } from "react";
import { Alert, Button, Card, Checkbox, Form, PageLayout, Select, Spinner, Switch, Table, Text } from "@bixlab/mtone";
import type { components } from "@labtrack/api-client";
import { api, errorMessage, KIND_LABELS, originHeader } from "../../lib/api";
import { useSession } from "../auth/session";
import { navigate, useRoute } from "../../lib/navigation";
import { listContributorCandidates } from "../people/queries";
import { canManageResults } from "./access";
import { EvidenceJob } from "./EvidenceJob";
import { bookPurposes, projectPurposes, publicationPurposes } from "./material-purposes";

type Schemas = components["schemas"];
type Selection = Schemas["EvidenceSelection"];
type Candidate = Schemas["EvidenceCandidate"];
type Preview = Schemas["EvidencePreview"];

const periods = [
  { value: "one_year", label: "近一年" },
  { value: "three_years", label: "近三年" },
  { value: "five_years", label: "近五年" },
  { value: "all", label: "全部" },
] as const;

const chapters = { publication: "论文", book: "著作与教材", project: "主持项目" };
const materialLabels = Object.fromEntries([...publicationPurposes, ...bookPurposes, ...projectPurposes]);
const availabilityLabels = { available: "可用", not_uploaded: "未上传", unreadable: "无法读取" };

function toggle<T>(items: T[], value: T, checked: boolean): T[] {
  return checked ? [...items, value] : items.filter((item) => item !== value);
}

export function EvidencePage() {
  const { session } = useSession();
  const { search } = useRoute();
  const requestedJob = new URLSearchParams(search).get("job");
  const jobId = requestedJob && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(requestedJob) ? requestedJob : null;
  const self = session?.effective;
  const canChooseMember = session?.access === "full" && canManageResults(self);
  const [contributors, setContributors] = useState<Schemas["ContributorCandidate"][]>();
  const [memberError, setMemberError] = useState("");

  useEffect(() => {
    if (!canChooseMember) return;
    const controller = new AbortController();
    const { signal } = controller;
    void listContributorCandidates(signal).then((result) => {
      if (signal.aborted) return;
      if (result.data) setContributors(result.data.filter(({ kind }) => kind !== "external"));
      else setMemberError(errorMessage(result.error, "无法读取办理对象"));
    }).catch(() => {
      if (!signal.aborted) setMemberError("无法读取办理对象");
    });
    return () => controller.abort();
  }, [canChooseMember]);

  if (!self) return null;
  const memberOptions = [{ value: self.personId, label: `本人 · ${self.name}` }];
  const otherMembers = (contributors ?? []).filter(({ id }) => id !== self.personId).map((person) => ({
    value: person.id,
    label: [person.name, KIND_LABELS[person.kind], !person.inGroup && "已离组"].filter(Boolean).join(" · "),
  }));
  const counts = new Map<string, number>();
  for (const { label } of otherMembers) counts.set(label, (counts.get(label) ?? 0) + 1);
  for (const { value, label } of otherMembers) {
    memberOptions.push({ value, label: counts.get(label) === 1 ? label : `${label} · ${value}` });
  }

  return (
    <PageLayout title="个人科研佐证" bordered={false}>
      <div className="lt-stack">
        {requestedJob && !jobId && <Alert tone="error" title="佐证作业链接无效" />}
        {jobId && (
          <EvidenceJob key={jobId} jobId={jobId} subjectName={(id) => (
            id === self.personId ? self.name : contributors?.find((person) => person.id === id)?.name
          )} />
        )}
        <EvidenceEditor selfId={self.personId} memberOptions={canChooseMember ? memberOptions : undefined}
          memberError={memberError} queued={(id) => navigate(`/evidence?job=${id}`)} />
      </div>
    </PageLayout>
  );
}

function EvidenceEditor({ selfId, memberOptions, memberError, queued }: {
  selfId: string;
  memberOptions?: Array<{ value: string; label: string }>;
  memberError: string;
  queued: (id: string) => void;
}) {
  const [selection, setSelection] = useState<Selection>({
    subjectId: selfId,
    period: "three_years",
    publicationIds: [],
    publicationMaterials: ["full_text"],
    bookIds: [],
    bookMaterials: ["cover"],
    projectIds: [],
    includeProjects: true,
  });
  const { subjectId, period, publicationIds, publicationMaterials, bookIds, bookMaterials, projectIds, includeProjects } = selection;
  const [candidates, setCandidates] = useState<Schemas["EvidenceCandidates"]>();
  const [candidateError, setCandidateError] = useState("");
  const [revision, setRevision] = useState(0);
  const [error, setError] = useState("");
  const [action, setAction] = useState<"preview" | "queue">();
  const [preview, setPreview] = useState<Preview>();
  const [confirmMissing, setConfirmMissing] = useState(false);
  const pending = useRef<AbortController>(null);
  const saving = action === "queue";
  const hasMaterials = Boolean(
    (publicationIds.length && publicationMaterials.length) || (bookIds.length && bookMaterials.length) ||
    (includeProjects && projectIds.length),
  );

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    void api.GET("/api/evidence/candidates", { params: { query: { subjectId, period } }, signal }).then((result) => {
      if (signal.aborted) return;
      if (result.data) {
        const next = result.data;
        setCandidates(next);
        // A refresh after a server conflict retains entries that are still selectable.
        setSelection((current) => ({
          ...current,
          publicationIds: current.publicationIds.filter((id) => next.publications.some((row) => row.id === id)),
          bookIds: current.bookIds.filter((id) => next.books.some((row) => row.id === id)),
          projectIds: current.projectIds.filter((id) => next.projects.some((row) => row.id === id)),
        }));
      } else setCandidateError(errorMessage(result.error, "无法读取候选成果"));
    }).catch(() => {
      if (!signal.aborted) setCandidateError("无法读取候选成果");
    });
    return () => controller.abort();
  }, [subjectId, period, revision]);

  useEffect(() => () => pending.current?.abort(), []);

  function clearPreview() {
    setPreview(undefined);
    setConfirmMissing(false);
  }

  function change(patch: Partial<Selection>) {
    if (saving) return;
    pending.current?.abort();
    setAction(undefined);
    setError("");
    clearPreview();
    setSelection((current) => ({ ...current, ...patch }));
  }

  function resetCandidates() {
    setCandidates(undefined);
    setCandidateError("");
  }

  function changeFilters(patch: Pick<Selection, "subjectId" | "period">) {
    if (saving || (patch.subjectId === subjectId && patch.period === period)) return;
    resetCandidates();
    change({ ...patch, publicationIds: [], bookIds: [], projectIds: [] });
  }

  function reloadCandidates() {
    resetCandidates();
    setRevision((current) => current + 1);
  }

  function clearDeniedSelection() {
    clearPreview();
    if (subjectId !== selfId) {
      resetCandidates();
      setSelection((current) => ({ ...current, subjectId: selfId, publicationIds: [], bookIds: [], projectIds: [] }));
    }
  }

  async function review(event: FormEvent) {
    event.preventDefault();
    if (!candidates || !hasMaterials || action) return;
    const controller = new AbortController();
    pending.current = controller;
    const { signal } = controller;
    setAction("preview");
    setError("");
    clearPreview();
    try {
      const result = await api.POST("/api/evidence/previews", {
        params: { header: originHeader() }, signal,
        body: {
          ...selection,
          publicationIds: publicationMaterials.length ? publicationIds : [],
          bookIds: bookMaterials.length ? bookIds : [],
          projectIds: includeProjects ? projectIds : [],
        },
      });
      if (signal.aborted) return;
      if (result.data) setPreview(result.data);
      else {
        setError(errorMessage(result.error, "无法核对材料"));
        if (result.response.status === 403) clearDeniedSelection();
        if (result.response.status === 404) reloadCandidates();
      }
    } catch {
      if (!signal.aborted) setError("无法核对材料，请稍后重试");
    } finally {
      if (!signal.aborted) setAction(undefined);
    }
  }

  async function queue() {
    if (!preview || action || preview.readiness === "all_missing" || (preview.readiness === "partial" && !confirmMissing)) return;
    const controller = new AbortController();
    pending.current = controller;
    const { signal } = controller;
    setAction("queue");
    setError("");
    try {
      const result = await api.POST("/api/evidence/jobs", {
        params: { header: originHeader() }, signal,
        body: { previewId: preview.previewId, confirmMissing: preview.readiness === "partial" && confirmMissing },
      });
      if (signal.aborted) return;
      if (result.data) {
        clearPreview();
        queued(result.data.id);
      } else {
        setError(errorMessage(result.error, "无法提交佐证作业"));
        if (result.response.status === 403) clearDeniedSelection();
        else if (result.response.status === 409 || result.response.status === 404) {
          clearPreview();
          reloadCandidates();
        }
      }
    } catch {
      if (!signal.aborted) setError("无法提交佐证作业，请稍后重试");
    } finally {
      if (!signal.aborted) setAction(undefined);
    }
  }

  return (
    <Form className="lt-stack" onSubmit={review}>
      <div className="lt-form-grid">
        {memberOptions && (
          <Form.Item label="办理对象">
            <Select label="办理对象" searchable value={subjectId} options={memberOptions} disabled={saving}
              onValueChange={(value) => { if (value) changeFilters({ subjectId: value, period }); }} />
          </Form.Item>
        )}
        <Form.Item label="期间">
          <Select label="期间" value={period} options={[...periods]} disabled={saving} onValueChange={(value) => {
            const selected = periods.find((item) => item.value === value);
            if (selected) changeFilters({ subjectId, period: selected.value });
          }} />
        </Form.Item>
      </div>
      {memberOptions && memberError && <Alert tone="error" title={memberError} />}
      {candidateError && (
        <Alert tone="error" title={candidateError}
          action={<Button type="button" variant="ghost" onClick={reloadCandidates}>重试</Button>} />
      )}
      {!candidates && !candidateError && <Spinner label="加载候选成果" />}
      {candidates && (
        <>
          <Card title={chapters.publication}>
            <div className="lt-stack lt-stack--sm">
              <MaterialChoices options={publicationPurposes} selected={publicationMaterials} disabled={saving}
                onChange={(publicationMaterials) => change({ publicationMaterials })} />
              <EntryChoices chapter={chapters.publication} candidates={candidates.publications} selected={publicationIds}
                disabled={saving || publicationMaterials.length === 0} onChange={(publicationIds) => change({ publicationIds })} />
            </div>
          </Card>
          <Card title={chapters.book}>
            <div className="lt-stack lt-stack--sm">
              <MaterialChoices options={bookPurposes} selected={bookMaterials} disabled={saving}
                onChange={(bookMaterials) => change({ bookMaterials })} />
              <EntryChoices chapter={chapters.book} candidates={candidates.books} selected={bookIds}
                disabled={saving || bookMaterials.length === 0} onChange={(bookIds) => change({ bookIds })} />
            </div>
          </Card>
          <Card title={chapters.project} extra={
            <Switch label="纳入主持项目" checked={includeProjects} disabled={saving}
              onCheckedChange={(includeProjects) => change({ includeProjects })} />
          }>
            <EntryChoices chapter={chapters.project} candidates={candidates.projects} selected={projectIds}
              disabled={saving || !includeProjects} onChange={(projectIds) => change({ projectIds })} />
          </Card>
          <div className="lt-row">
            <Button type="submit" tone="accent" variant={preview ? "outline" : "solid"}
              loading={action === "preview"} disabled={!hasMaterials || Boolean(action)}>
              核对材料
            </Button>
          </div>
        </>
      )}
      {error && <Alert tone="error" title={error} />}
      {preview && (
        <Card title="材料核对">
          <div className="lt-stack">
            <div className="lt-table-wrap">
              <Table>
                <thead><tr><th scope="col">章节</th><th scope="col">成果</th><th scope="col">材料</th>
                  <th scope="col">范围</th><th scope="col">状态</th></tr></thead>
                <tbody>
                  {preview.materials.map((material) => (
                    <tr key={`${material.chapter}-${material.itemId}-${material.purpose}`}>
                      <td>{chapters[material.chapter]}</td>
                      <td>{material.title}</td>
                      <td>{materialLabels[material.purpose]}</td>
                      <td>{material.pages === "first" ? "首页" : "全文"}</td>
                      <td>{availabilityLabels[material.availability]}</td>
                    </tr>
                  ))}
                </tbody>
              </Table>
            </div>
            {preview.readiness === "all_missing" && <Alert tone="error" title="所选材料全部缺失，无法生成 PDF" />}
            {preview.readiness === "partial" && (
              <Checkbox label="仅导出已有材料" checked={confirmMissing} disabled={saving} onCheckedChange={setConfirmMissing} />
            )}
            <div className="lt-row">
              <Button type="button" tone="accent" variant="solid" loading={saving} onClick={() => void queue()}
                disabled={saving || preview.readiness === "all_missing" || (preview.readiness === "partial" && !confirmMissing)}>
                生成 PDF
              </Button>
            </div>
          </div>
        </Card>
      )}
    </Form>
  );
}

function MaterialChoices<T extends string>({ options, selected, disabled, onChange }: {
  options: ReadonlyArray<readonly [T, string]>;
  selected: T[];
  disabled: boolean;
  onChange: (values: T[]) => void;
}) {
  return (
    <div className="lt-row">
      {options.map(([value, label]) => (
        <Checkbox key={value} label={label} checked={selected.includes(value)} disabled={disabled}
          onCheckedChange={(checked) => onChange(toggle(selected, value, checked))} />
      ))}
    </div>
  );
}

function EntryChoices({ chapter, candidates, selected, disabled, onChange }: {
  chapter: string;
  candidates: Candidate[];
  selected: string[];
  disabled: boolean;
  onChange: (ids: string[]) => void;
}) {
  if (!candidates.length) return <Text muted>该期间暂无候选条目</Text>;
  const allChecked = selected.length === candidates.length;
  return (
    <div className="lt-stack lt-stack--sm" role="group" aria-label={chapter}>
      {candidates.length > 1 && (
        <Checkbox label={`全选${chapter}`} checked={allChecked} indeterminate={!allChecked && selected.length > 0}
          disabled={disabled} onCheckedChange={(checked) => onChange(checked ? candidates.map(({ id }) => id) : [])} />
      )}
      {candidates.map(({ id, title, month }) => (
        <Checkbox key={id} label={month ? `${title} · ${month}` : title} checked={selected.includes(id)} disabled={disabled}
          onCheckedChange={(checked) => onChange(toggle(selected, id, checked))} />
      ))}
    </div>
  );
}
