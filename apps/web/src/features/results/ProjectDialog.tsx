import { useEffect, useId, useState, type FormEvent } from "react";
import { Alert, Button, Dialog, Form, Input, Select, Spinner, useToast } from "@bixlab/mtone";
import type { components, operations } from "@labtrack/api-client";
import { api, errorCode, errorMessage, KIND_LABELS, originHeader } from "../../lib/api";
import { listContributorCandidates } from "../people/queries";
import type { ProjectDetail } from "./queries";

type Contributor = components["schemas"]["ContributorCandidate"];
type ProjectInput = operations["createProject"]["requestBody"]["content"]["application/json"];

export function ProjectDialog({ project, close, saved, refresh }: {
  project?: ProjectDetail;
  close: () => void;
  saved: (project: ProjectDetail) => void;
  refresh?: () => void;
}) {
  const formId = useId();
  const toast = useToast();
  const [title, setTitle] = useState(project?.title ?? "");
  const [leaderId, setLeaderId] = useState<string | null>(project?.leader.id ?? null);
  const [memberIds, setMemberIds] = useState(project?.members.map(({ id }) => id) ?? []);
  const [fundingSource, setFundingSource] = useState(project?.fundingSource ?? "");
  const [fundingNumber, setFundingNumber] = useState(project?.fundingNumber ?? "");
  const [startMonth, setStartMonth] = useState(project?.startMonth ?? "");
  const [endMonth, setEndMonth] = useState(project?.endMonth ?? "");
  const [candidates, setCandidates] = useState<Contributor[]>();
  const [candidateError, setCandidateError] = useState("");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [stale, setStale] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    void listContributorCandidates(controller.signal).then((result) => {
      if (controller.signal.aborted) return;
      if (result.data) setCandidates(result.data);
      else setCandidateError(errorMessage(result.error, "无法读取人员档案"));
    }).catch(() => {
      if (!controller.signal.aborted) setCandidateError("无法读取人员档案");
    });
    return () => controller.abort();
  }, []);

  const options = (candidates ?? []).map((person) => ({
    value: person.id,
    label: [person.name, KIND_LABELS[person.kind], person.affiliation].filter(Boolean).join(" · "),
  }));
  const remaining = options.filter((option) => option.value !== leaderId && !memberIds.includes(option.value));
  const byId = new Map(options.map((option) => [option.value, option.label]));

  function move(index: number, direction: -1 | 1) {
    setMemberIds((previous) => {
      const reordered = [...previous];
      [reordered[index], reordered[index + direction]] = [reordered[index + direction], reordered[index]];
      return reordered;
    });
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (saving || stale || !candidates) return;
    if (!title.trim() || !leaderId) {
      setError("请填写项目名称并选择负责人");
      return;
    }
    if (startMonth && endMonth && startMonth > endMonth) {
      setError("开始年月不能晚于结束年月");
      return;
    }
    setError("");
    setSaving(true);
    const body: ProjectInput = {
      title: title.trim(), leaderId, memberIds,
      fundingSource: fundingSource.trim() || null, fundingNumber: fundingNumber.trim() || null,
      startMonth: startMonth || null, endMonth: endMonth || null,
    };
    const header = originHeader();
    try {
      const result = project ? await api.PUT("/api/projects/{projectId}", {
        params: { path: { projectId: project.id }, header },
        body: { ...body, version: project.version },
      }) : await api.POST("/api/projects", { params: { header }, body });
      if (result.data) {
        toast.success({ title: "项目已保存" });
        saved(result.data);
      } else if (errorCode(result.error) === "STALE_VERSION") {
        setStale(true);
        setError("项目已更新，请关闭后重新编辑");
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
      title={project ? "编辑项目" : "登记项目"}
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
        {candidateError && <Alert tone="error" title={candidateError} />}
        <Form.Item label="项目名称" required>
          <Input aria-label="项目名称" maxLength={200} value={title} onChange={(event) => setTitle(event.target.value)} required />
        </Form.Item>
        {candidates ? (
          <>
            <Form.Item label="负责人" required>
              <Select label="负责人" searchable value={leaderId} options={options} required onValueChange={(id) => {
                setLeaderId(id);
                setMemberIds((ids) => ids.filter((memberId) => memberId !== id));
              }} />
            </Form.Item>
            <Form.Item label="参与人">
              <Select label="添加参与人" placeholder="添加参与人" searchable value={null} options={remaining}
                onValueChange={(id) => { if (id) setMemberIds((ids) => [...ids, id]); }} />
            </Form.Item>
            {memberIds.length > 0 && (
              <ol>
                {memberIds.map((id, index) => (
                  <li key={id}>
                    <div className="lt-row">
                      <span>{byId.get(id)}</span>
                      <Button type="button" size="sm" variant="ghost" disabled={index === 0}
                        aria-label={`上移 ${byId.get(id)}`} onClick={() => move(index, -1)}>上移</Button>
                      <Button type="button" size="sm" variant="ghost" disabled={index === memberIds.length - 1}
                        aria-label={`下移 ${byId.get(id)}`} onClick={() => move(index, 1)}>下移</Button>
                      <Button type="button" size="sm" variant="ghost" aria-label={`移除 ${byId.get(id)}`}
                        onClick={() => setMemberIds((ids) => ids.filter((memberId) => memberId !== id))}>移除</Button>
                    </div>
                  </li>
                ))}
              </ol>
            )}
          </>
        ) : !candidateError && <Spinner label="加载人员档案" />}
        <div className="lt-form-grid">
          <Form.Item label="资助来源">
            <Input aria-label="资助来源" maxLength={200} value={fundingSource} onChange={(event) => setFundingSource(event.target.value)} />
          </Form.Item>
          <Form.Item label="资助编号">
            <Input aria-label="资助编号" maxLength={200} value={fundingNumber} onChange={(event) => setFundingNumber(event.target.value)} />
          </Form.Item>
          <Form.Item label="开始年月">
            <Input aria-label="开始年月" type="month" value={startMonth} onChange={(event) => setStartMonth(event.target.value)} />
          </Form.Item>
          <Form.Item label="结束年月">
            <Input aria-label="结束年月" type="month" value={endMonth} onChange={(event) => setEndMonth(event.target.value)} />
          </Form.Item>
        </div>
      </Form>
    </Dialog>
  );
}
