import * as React from "react";
import { Alert, Button, Dialog, Form, Input, Select } from "@bixlab/mtone";
import {
  api,
  DEGREE_LABELS,
  errorMessage,
  KIND_LABELS,
  originHeader,
  type DegreeName,
  type PersonKind,
  type PersonView,
} from "../../lib/api";
import { listDirections, listPeople, type Direction } from "./queries";

export const PERSON_KINDS = (Object.keys(KIND_LABELS) as PersonKind[]).map((value) => ({
  value,
  label: KIND_LABELS[value],
}));
export const DEGREES = (Object.keys(DEGREE_LABELS) as DegreeName[]).map((value) => ({
  value,
  label: DEGREE_LABELS[value],
}));

type Props = {
  person?: PersonView;
  canManageGroup: boolean;
  fixedKind?: PersonKind;
  onClose: () => void;
  onSaved: (person: PersonView) => void;
};

export function PersonEditorDialog({ person, canManageGroup, fixedKind, onClose, onSaved }: Props) {
  const formId = React.useId();
  const [draft, setDraft] = React.useState({
    name: person?.name ?? "",
    nameEn: person?.nameEn ?? "",
    kind: person?.kind ?? fixedKind ?? (canManageGroup ? "student" : "external"),
    advisorId: person?.advisorId ?? null,
    directionId: person?.directionId ?? null,
    affiliation: person?.affiliation ?? "",
    studentNumber: person?.private?.studentNumber ?? "",
    degree: person?.degree ?? null,
    enrollmentMonth: person?.enrollmentMonth ?? "",
    phone: person?.private?.phone ?? "",
    homeAddress: person?.private?.homeAddress ?? "",
  });
  const [advisors, setAdvisors] = React.useState<PersonView[]>([]);
  const [directions, setDirections] = React.useState<Direction[]>([]);
  const [loadingChoices, setLoadingChoices] = React.useState(false);
  const [choicesError, setChoicesError] = React.useState<string>();
  const [saving, setSaving] = React.useState(false);
  const [error, setError] = React.useState<string>();

  React.useEffect(() => {
    if (draft.kind !== "student") return;
    const request = new AbortController();
    setLoadingChoices(true);
    setChoicesError(undefined);
    void Promise.all([
      listPeople({ query: { kind: "advisor" }, signal: request.signal }),
      listDirections({ signal: request.signal }),
    ]).then(([people, directions]) => {
      if (request.signal.aborted) return;
      if (people.data) setAdvisors(people.data);
      if (directions.data) setDirections(directions.data);
      if (!people.data || !directions.data) {
        setChoicesError(errorMessage(people.error ?? directions.error, "无法读取导师或研究方向"));
      }
    }).catch(() => {
      if (!request.signal.aborted) setChoicesError("无法读取导师或研究方向");
    }).finally(() => {
      if (!request.signal.aborted) setLoadingChoices(false);
    });
    return () => request.abort();
  }, [draft.kind]);

  function put<K extends keyof typeof draft>(key: K, value: (typeof draft)[K]) {
    setDraft((previous) => ({ ...previous, [key]: value }));
  }

  async function save(event: React.FormEvent) {
    event.preventDefault();
    if (saving) return;
    const name = draft.name.trim();
    if (!name) {
      setError("请填写姓名");
      return;
    }
    setError(undefined);
    setSaving(true);
    try {
      const fields = {
        name,
        ...(draft.kind === "student" && {
          studentNumber: draft.studentNumber.trim() || undefined,
          degree: draft.degree ?? undefined,
          enrollmentMonth: draft.enrollmentMonth.trim() || undefined,
        }),
        ...(canManageGroup && {
          phone: draft.phone.trim() || undefined,
          homeAddress: draft.homeAddress.trim() || undefined,
        }),
      };
      const nextNameEn = draft.nameEn.trim() || null;
      const result = person
        ? await api.PATCH("/api/people/{personId}", {
          params: { path: { personId: person.id }, header: originHeader() },
          body: {
            ...fields, version: person.version,
            ...(nextNameEn !== (person.nameEn ?? null) && { nameEn: nextNameEn }),
            ...(draft.advisorId !== person.advisorId && { advisorId: draft.advisorId }),
            ...(draft.directionId !== person.directionId && { directionId: draft.directionId }),
            ...(draft.kind === "external" && { affiliation: draft.affiliation.trim() || null }),
          },
        })
        : await api.POST("/api/people", {
          params: { header: originHeader() },
          body: {
            ...fields, kind: draft.kind,
            ...(nextNameEn && { nameEn: nextNameEn }),
            ...(draft.kind === "student" && {
              advisorId: draft.advisorId ?? undefined,
              directionId: draft.directionId ?? undefined,
            }),
            ...(draft.kind === "external" && { affiliation: draft.affiliation.trim() || undefined }),
          },
        });
      if (result.data) onSaved(result.data);
      else setError(errorMessage(result.error, "无法保存档案"));
    } catch {
      setError("无法保存档案");
    } finally {
      setSaving(false);
    }
  }

  const advisorOptions = advisors
    .filter((advisor) => advisor.inGroup || advisor.id === person?.advisorId)
    .map((advisor) => ({
      value: advisor.id,
      label: `${advisor.name} · ${advisor.id.slice(0, 8)}${advisor.inGroup ? "" : "（已离组）"}`,
      disabled: !advisor.inGroup,
    }));
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !saving) onClose();
      }}
      title={person ? "编辑档案" : fixedKind === "student" ? "新建学生档案" : canManageGroup ? "新建人员档案" : "补建外部作者"}
      footer={
        <div className="lt-row">
          <Button variant="ghost" disabled={saving} onClick={onClose}>取消</Button>
          <Button type="submit" form={formId} variant="solid" tone="accent" loading={saving}>
            {person ? "保存" : "创建"}
          </Button>
        </div>
      }
    >
      <Form id={formId} onSubmit={save} className="lt-stack">
        {error && <Alert tone="error" title={error} />}
        {draft.kind === "student" && choicesError && <Alert tone="error" title={choicesError} />}
        <div className="lt-form-grid">
          <Form.Item label="姓名" required>
            <Input aria-label="姓名" required value={draft.name} onChange={(e) => put("name", e.target.value)} />
          </Form.Item>
          <Form.Item label="英文姓名">
            <Input
              aria-label="英文姓名"
              placeholder="如 Xingjian Xu"
              value={draft.nameEn}
              onChange={(e) => put("nameEn", e.target.value)}
            />
          </Form.Item>
          {!person && !fixedKind && canManageGroup && (
            <Form.Item label="类别" required>
              <Select options={PERSON_KINDS} value={draft.kind} onValueChange={(value) => put("kind", value as PersonKind)} />
            </Form.Item>
          )}
          {draft.kind === "student" && (
            <>
              <Form.Item label="指导导师">
                <Select label="指导导师" value={draft.advisorId} onValueChange={(value) => put("advisorId", value)}
                  options={advisorOptions} disabled={loadingChoices || Boolean(choicesError)} placeholder="未分配" searchable clearable />
              </Form.Item>
              <Form.Item label="研究方向">
                <Select label="研究方向" value={draft.directionId} onValueChange={(value) => put("directionId", value)}
                  options={directions.map(({ id, name }) => ({ value: id, label: name }))}
                  disabled={loadingChoices || Boolean(choicesError)} placeholder="未分配" searchable clearable />
              </Form.Item>
              <Form.Item label="学号">
                <Input value={draft.studentNumber} required={Boolean(person?.private?.studentNumber)}
                  onChange={(e) => put("studentNumber", e.target.value)} />
              </Form.Item>
              <Form.Item label="学位">
                <Select value={draft.degree} options={DEGREES} onValueChange={(value) => put("degree", value as DegreeName | null)}
                  clearable={!person?.degree} placeholder="未填写" />
              </Form.Item>
              <Form.Item label="入学年月">
                <Input value={draft.enrollmentMonth} required={Boolean(person?.enrollmentMonth)} pattern="[0-9]{4}-(0[1-9]|1[0-2])"
                  placeholder="YYYY-MM" onChange={(e) => put("enrollmentMonth", e.target.value)} />
              </Form.Item>
            </>
          )}
          {draft.kind === "external" && (
            <Form.Item label="署名单位">
              <Input aria-label="署名单位" value={draft.affiliation} onChange={(e) => put("affiliation", e.target.value)} />
            </Form.Item>
          )}
          {canManageGroup && (
            <>
              <Form.Item label="手机号">
                <Input value={draft.phone} required={Boolean(person?.private?.phone)} onChange={(e) => put("phone", e.target.value)} />
              </Form.Item>
              <Form.Item label="家庭住址">
                <Input value={draft.homeAddress} required={Boolean(person?.private?.homeAddress)}
                  onChange={(e) => put("homeAddress", e.target.value)} />
              </Form.Item>
            </>
          )}
        </div>
      </Form>
    </Dialog>
  );
}
