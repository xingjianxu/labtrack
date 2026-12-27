import { beijingTime } from "../../lib/business-time";
import * as React from "react";
import { Alert, Button, Card, Text } from "@bixlab/mtone";
import type { operations } from "@labtrack/api-client";
import { api, errorMessage, originHeader } from "../../lib/api";
import { LINK_STATUS } from "./InvitationPanel";

type Setup = operations["getAccountSetupStatus"]["responses"][200]["content"]["application/json"];

export function SetupPanel({
  accountId,
  enabled,
  embedded = false,
}: {
  accountId: string;
  enabled: boolean;
  embedded?: boolean;
}) {
  const [state, setState] = React.useState<Setup>();
  const [url, setUrl] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState("");
  const endpoint = "/api/admin/accounts/{accountId}/password-setup";
  const load = React.useCallback(async () => {
    const res = await api.GET(endpoint, { params: { path: { accountId } } });
    if (!res.data) throw new Error(errorMessage(res.error));
    setState(res.data);
  }, [accountId]);
  React.useEffect(() => { void load().catch(() => setError("无法读取设密状态")); }, [load]);
  async function change(reissue: boolean) {
    setBusy(true); setError(""); setUrl("");
    const params = { path: { accountId }, header: originHeader() };
    try {
      if (reissue) {
        const result = await api.POST(endpoint, { params });
        if (!result.data) throw new Error(errorMessage(result.error));
        setUrl(result.data.setupUrl);
      } else {
        const result = await api.DELETE(endpoint, { params });
        if (result.error) throw new Error(errorMessage(result.error));
      }
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "设密链接操作失败");
    } finally {
      setBusy(false);
    }
  }
  const content = (
    <div className="lt-stack">
      {error && <Alert tone="error" title={error} />}
      {state && <div className="lt-row">
        <Text>{LINK_STATUS[state.status]}{state.expiresAt && ` · 有效至 ${beijingTime(state.expiresAt, true)}`}</Text>
        {enabled && ["active", "expired", "revoked"].includes(state.status) &&
          <Button disabled={busy} onClick={() => void change(true)}>重发设密链接</Button>}
        {state.status === "active" && <Button disabled={busy} onClick={() => void change(false)}>作废设密链接</Button>}
      </div>}
      {url && <Text code copyable={{ text: url }}>{url}</Text>}
    </div>
  );
  return embedded ? content : <Card title="初始设密">{content}</Card>;
}
