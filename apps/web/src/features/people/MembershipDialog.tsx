import { useState } from "react";
import { Alert, Button, Dialog, Form, Input, Select, Text } from "@bixlab/mtone";
import { api, errorMessage, originHeader, type PersonView } from "../../lib/api";

export function MembershipDialog({ person, onClose, onSaved }: {
  person: PersonView;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [kind, setKind] = useState<"departed" | "graduated">("departed");
  const [note, setNote] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const action = person.inGroup ? "办理离组" : "恢复在组";

  async function submit() {
    if (saving) return;
    setSaving(true);
    setError("");
    const params = { path: { personId: person.id }, header: originHeader() };
    try {
      const result = person.inGroup
        ? await api.POST("/api/people/{personId}/departure", { params,
            body: { version: person.version, kind, ...(note.trim() && { note: note.trim() }) } })
        : await api.POST("/api/people/{personId}/reinstatement", { params, body: { version: person.version } });
      if (result.response.status === 204) onSaved();
      else setError(errorMessage(result.error, action + "失败"));
    } catch {
      setError(action + "失败");
    } finally {
      setSaving(false);
    }
  }

  return <Dialog open title={action + " · " + person.name} onOpenChange={(open) => { if (!open && !saving) onClose(); }}
    footer={<div className="lt-row">
      <Button variant="ghost" disabled={saving} onClick={onClose}>取消</Button>
      <Button variant="solid" tone={person.inGroup ? "danger" : "accent"} loading={saving} onClick={submit}>{action}</Button>
    </div>}>
    <div className="lt-stack">
      {error && <Alert tone="error" title={error} />}
      {person.inGroup ? <>
        {person.kind === "student" && <Form.Item label="办理类型">
          <Select aria-label="办理类型" value={kind} options={[{ value: "departed", label: "离组" }, { value: "graduated", label: "毕业" }]}
            onValueChange={(value) => setKind(value === "graduated" ? "graduated" : "departed")} />
        </Form.Item>}
        <Form.Item label="办理说明（选填）">
          <Input aria-label="办理说明（选填）" value={note} onChange={(event) => setNote(event.target.value)} />
        </Form.Item>
        <Text>提交后立即收回组内工作权限，未结事项由有权导师或管理员继续办理。</Text>
      </> : <Text>按现有账号和角色恢复资格，保留已完成的转派和裁决。</Text>}
    </div>
  </Dialog>;
}
