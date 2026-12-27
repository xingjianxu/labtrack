import { beijingTime } from "../../lib/business-time";
import * as React from "react";
import { Alert, Button, Card, Form, Input, Text, Title } from "@bixlab/mtone";
import { api, errorMessage, originHeader, type PersonView } from "../../lib/api";
import { useSession } from "../auth/session";
import { SetupPanel } from "../people/SetupPanel";
import { StudentProfileCard } from "../people/StudentDirectory";
import { getPerson } from "../people/queries";
import { navigate } from "../../lib/navigation";
import { useDetailBreadcrumb } from "../../layout/breadcrumbs";

export function SwitchBanner() {
  const { session, invalidSwitch, restore } = useSession();
  const [error, setError] = React.useState("");
  if (
    !invalidSwitch &&
    (!session || session.real.accountId === session.effective.accountId)
  )
    return null;
  async function exit() {
    try {
      if (await restore()) navigate("/", { replace: true });
    } catch (err) {
      setError(err instanceof Error ? err.message : "退出切换失败");
    }
  }
  return (
    <div className="lt-row lt-switch-banner" role="status">
      <Text strong>
        {invalidSwitch ? (
          "当前代办身份已失效"
        ) : (
          <>
            <StudentProfileCard
              personId={session!.real.personId}
              name={session!.real.name}
            />
            {" 正在代办 "}
            <StudentProfileCard
              personId={session!.effective.personId}
              name={session!.effective.name}
            />
          </>
        )}
      </Text>
      <Button onClick={() => void exit()}>退出切换</Button>
      {error && <Alert tone="error" title={error} />}
    </div>
  );
}

export function OwnPasswordPage({ required = false }: { required?: boolean }) {
  const { logout, refreshSession } = useSession();
  const [currentPassword, setCurrent] = React.useState("");
  const [newPassword, setNext] = React.useState("");
  const [confirmPassword, setConfirmPassword] = React.useState("");
  const [error, setError] = React.useState("");
  const [saved, setSaved] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const retryingSession = required && saved;

  async function refreshAccess() {
    const next = await refreshSession();
    if (!next || next.access === "change_password") {
      setError("暂时无法刷新会话，请重试");
    }
  }

  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      if (retryingSession) {
        await refreshAccess();
        return;
      }
      setSaved(false);
      if (newPassword !== confirmPassword) {
        setError("两次输入的密码不一致");
        return;
      }
      const res = await api.PUT("/api/me/password", {
        params: { header: originHeader() },
        body: { currentPassword, newPassword },
      });
      if (res.response.status !== 204) throw new Error(errorMessage(res.error, "修改密码失败"));
      setSaved(true);
      setCurrent("");
      setNext("");
      setConfirmPassword("");
      if (required) await refreshAccess();
    } catch (err) {
      setError(err instanceof Error ? err.message : "修改密码失败");
    } finally {
      setBusy(false);
    }
  }
  async function exit() {
    setBusy(true);
    setError("");
    try {
      await logout();
    } catch (error) {
      setError(error instanceof Error ? error.message : "退出登录失败，请重试");
    } finally {
      setBusy(false);
    }
  }

  const card = (
    <Card
      className={required ? "lt-auth-card" : undefined}
      title={required ? <Title level={3} style={{ margin: 0 }}>继续前请修改密码</Title> : "修改密码"}
      extra={required && (
        <Button variant="ghost" size="sm" disabled={busy} onClick={() => void exit()}>
          退出登录
        </Button>
      )}
    >
      <Form onSubmit={save} className="lt-stack">
        {error && <Alert tone="error" title={error} />}
        {saved && <Alert tone="success" title="密码已更新，其他会话已下线" />}
        {!retryingSession && (
          <>
            <Form.Item label="当前密码" required>
              <Input.Password
                required
                autoComplete="current-password"
                value={currentPassword}
                onChange={(e) => setCurrent(e.target.value)}
              />
            </Form.Item>
            <Form.Item label="新密码（8–128 位）" required>
              <Input.Password
                required
                minLength={8}
                maxLength={128}
                autoComplete="new-password"
                value={newPassword}
                onChange={(e) => setNext(e.target.value)}
              />
            </Form.Item>
            <Form.Item label="确认新密码" required>
              <Input.Password
                required
                name="confirmPassword"
                autoComplete="new-password"
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
              />
            </Form.Item>
          </>
        )}
        <Button type="submit" tone={required ? "accent" : undefined} loading={busy}>
          {retryingSession ? "重试进入系统" : "保存密码"}
        </Button>
      </Form>
    </Card>
  );
  return required ? <main className="lt-auth-page">{card}</main> : card;
}

export function AccountPage({ personId }: { personId: string }) {
  const { session, setSession, refreshSession, withExitGuard } = useSession();
  const [person, setPerson] = React.useState<PersonView | null>(null);
  const [error, setError] = React.useState("");
  const [notice, setNotice] = React.useState("");
  const [link, setLink] = React.useState<{
    resetUrl: string;
    expiresAt: string;
  } | null>(null);
  const [busy, setBusy] = React.useState(false);
  const load = React.useCallback(async (signal?: AbortSignal) => {
    try {
      const res = await getPerson(personId, signal);
      if (signal?.aborted) return;
      setPerson(res.data ?? null);
      if (!res.data) setError(errorMessage(res.error, "无法读取成员档案"));
    } catch {
      if (signal?.aborted) return;
      setPerson(null);
      setError("无法读取成员档案");
    }
  }, [personId]);
  React.useEffect(() => {
    const request = new AbortController();
    void load(request.signal);
    return () => request.abort();
  }, [load]);
  const acct = person?.account;
  const own = acct?.id === session?.real.accountId;
  async function act(action: "status" | "revoke" | "reset" | "switch") {
    if (!acct || busy) return;
    setBusy(true);
    setError("");
    setNotice("");
    setLink(null);
    const params = { path: { accountId: acct.id }, header: originHeader() };
    try {
      if (action === "status") {
        const res = await api.PUT("/api/admin/accounts/{accountId}/status", {
          params,
          body: { enabled: !acct.enabled, version: acct.version },
        });
        if (res.error) throw new Error(errorMessage(res.error));
        await load();
        setNotice(res.data.enabled ? "账号已启用" : "账号已禁用，原会话已撤销");
      } else if (action === "revoke") {
        const res = await api.DELETE(
          "/api/admin/accounts/{accountId}/sessions",
          { params },
        );
        if (res.error) throw new Error(errorMessage(res.error));
        if (own) await refreshSession();
        else setNotice("全部会话已下线");
      } else if (action === "reset") {
        const res = await api.POST(
          "/api/admin/accounts/{accountId}/password-resets",
          { params },
        );
        if (res.error) throw new Error(errorMessage(res.error));
        setLink(res.data);
      } else {
        const switched = await withExitGuard(async () => {
          const res = await api.POST("/api/session/impersonation", {
            params: { header: originHeader() },
            body: { targetAccountId: acct.id },
          });
          if (res.error) throw new Error(errorMessage(res.error));
          setSession(res.data);
        });
        if (switched) navigate("/", { replace: true });
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "账号操作失败");
      await load();
    } finally {
      setBusy(false);
    }
  }
  useDetailBreadcrumb(person ? "账号管理" : undefined, person ? {
    label: person.name,
    href: `/people/${personId}`,
  } : undefined);
  return (
    <div className="lt-stack">
      <Title level={2}>
        {person ? <StudentProfileCard personId={person.id} name={person.name} /> : null} 账号管理
      </Title>
      {error && <Alert tone="error" title={error} />}
      {notice && <Alert tone="success" title={notice} />}
      {person && acct && <SetupPanel accountId={acct.id} enabled={Boolean(acct.enabled && person.inGroup)} />}
      {person && acct && (
        <Card title={acct.enabled ? "账号已启用" : "账号已禁用"}>
          <div className="lt-stack">
            <Text>{person.private?.loginEmail}</Text>
            <div className="lt-row">
              {!own && (
                <Button disabled={busy} onClick={() => void act("status")}>
                  {acct.enabled ? "禁用账号" : "启用账号"}
                </Button>
              )}
              {acct.enabled && (
                <>
                  <Button disabled={busy} onClick={() => void act("revoke")}>
                    强制下线
                  </Button>
                  <Button disabled={busy} onClick={() => void act("reset")}>
                    生成密码重置链接
                  </Button>
                  {!own && !acct.roles.includes("admin") && (
                    <Button disabled={busy} onClick={() => void act("switch")}>
                      切换至此身份
                    </Button>
                  )}
                </>
              )}
            </div>
            {link && (
              <div className="lt-stack">
                <Text>
                  重置链接有效至 {beijingTime(link.expiresAt, true)}
                </Text>
                <Text code copyable={{ text: link.resetUrl }}>
                  {link.resetUrl}
                </Text>
              </div>
            )}
          </div>
        </Card>
      )}
    </div>
  );
}
