import { beijingTime } from "../../lib/business-time";
import * as React from "react";
import { Alert, Button, Card, Form, Input, Text } from "@bixlab/mtone";
import type { operations } from "@labtrack/api-client";
import { api, errorMessage, originHeader, type PersonView } from "../../lib/api";

type Invitation = operations["listInvitations"]["responses"][200]["content"]["application/json"][number];
export const LINK_STATUS = {
  active: "待使用", consumed: "已使用", expired: "已过期", revoked: "已作废",
  unavailable: "档案或邮箱已不可用", none: "无设密链接",
};

export function InvitationPanel({ person }: { person: PersonView }) {
  const [rows, setRows] = React.useState<Invitation[]>();
  const [email, setEmail] = React.useState("");
  const [url, setUrl] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState("");
  const load = React.useCallback(async () => {
    const response = await api.GET("/api/admin/invitations", { params: { query: { personId: person.id } } });
    if (!response.data) throw new Error(errorMessage(response.error));
    setRows(response.data);
  }, [person.id]);
  React.useEffect(() => { void load().catch(() => setError("无法读取邀请记录")); }, [load]);

  async function act(action: "issue" | "reissue" | "revoke", invitationId = "") {
    setBusy(true);
    setError("");
    setUrl("");
    const params = { path: { invitationId }, header: originHeader() };
    try {
      if (action === "revoke") {
        const res = await api.DELETE("/api/admin/invitations/{invitationId}", { params });
        if (res.error) throw new Error(errorMessage(res.error));
      } else {
        const res = action === "issue" ? await api.POST("/api/admin/invitations", {
          params: { header: originHeader() }, body: { personId: person.id, personVersion: person.version, email },
        }) : await api.POST("/api/admin/invitations/{invitationId}/reissue", { params });
        if (!res.data) throw new Error(errorMessage(res.error));
        setUrl(res.data.invitationUrl);
      }
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "无法办理邀请");
    } finally {
      setBusy(false);
    }
  }
  const eligible = person.inGroup && !person.account;
  const active = rows?.find(row => row.status === "active");
  if (rows && !rows.length && !eligible && !error) return null;
  return <Card title="成员邀请">
    <div className="lt-stack">
      {error && <Alert tone="error" title={error} />}
      {eligible && rows && !active && <Form className="lt-row" onSubmit={event => {
        event.preventDefault(); void act("issue");
      }}>
        <Form.Item label="受邀人登录邮箱" required><Input type="email" required value={email}
          onChange={event => setEmail(event.target.value)} /></Form.Item>
        <Button type="submit" disabled={busy}>生成邀请链接</Button>
      </Form>}
      {rows?.map(row => <div className="lt-row" key={row.id}>
        <Text>{row.email} · {LINK_STATUS[row.status]} · 有效至 {beijingTime(row.expiresAt, true)}</Text>
        {eligible && row.status !== "consumed" && row.status !== "unavailable" && (!active || row.id === active.id) &&
          <Button disabled={busy} onClick={() => void act("reissue", row.id)}>重发邀请</Button>}
        {row.status === "active" &&
          <Button disabled={busy} onClick={() => void act("revoke", row.id)}>作废邀请</Button>}
      </div>)}
      {url && <Text code copyable={{ text: url }}>{url}</Text>}
    </div>
  </Card>;
}
