import * as React from "react";
import { Alert, Button, Card, Form, Input, Result, Title } from "@bixlab/mtone";
import { api, errorMessage, originHeader } from "../../lib/api";
import { useSession } from "./session";
import { navigate, useRoute } from "../../lib/navigation";

function parseSetupFragment(hash: string, reset: boolean): { personId: string; token: string } | null {
  const raw = hash.startsWith("#") ? hash.slice(1) : hash;
  const params = new URLSearchParams(raw);
  const personId = params.get("personId")?.trim() ?? "";
  const token = params.get("token")?.trim() ?? "";
  if ((!reset && !personId) || !token) return null;
  return { personId, token };
}

export function SetPasswordPage({ reset = false, invitation = false }: { reset?: boolean; invitation?: boolean }) {
  const { hash } = useRoute();
  const { refreshSession } = useSession();
  const setup = React.useMemo(() => parseSetupFragment(hash, reset), [hash, reset]);
  const [password, setPassword] = React.useState("");
  const [confirm, setConfirm] = React.useState("");
  const [submitting, setSubmitting] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [done, setDone] = React.useState(false);

  const onSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!setup) {
      setError("设密链接无效或缺少参数");
      return;
    }
    if (password.length < 8 || password.length > 128) {
      setError("密码长度须在 8 到 128 位之间");
      return;
    }
    if (password !== confirm) {
      setError("两次输入的密码不一致");
      return;
    }
    setSubmitting(true);
    try {
      const res = reset ? await api.POST("/api/password-resets", {
        params: { header: originHeader() }, body: { token: setup.token, newPassword: password },
      }) : await api.POST(invitation ? "/api/invitations/accept" : "/api/password-setup", {
        params: { header: originHeader() },
        body: { personId: setup.personId, token: setup.token, password },
      });
      if (res.response.status === 204) {
        navigate(window.location.pathname, { replace: true });
        if (reset) await refreshSession();
        setDone(true);
      } else {
        setError(errorMessage(res.error, "设密失败"));
      }
    } catch {
      setError("无法提交，请稍后重试");
    } finally {
      setSubmitting(false);
    }
  };

  if (done) {
    return (
      <main className="lt-auth-page">
        <Card className="lt-auth-card">
          <Result
            status="success"
            title="密码已设置"
            extra={
              <Button variant="solid" tone="accent" onClick={() => navigate("/login", { replace: true })}>
                前往登录
              </Button>
            }
          />
        </Card>
      </main>
    );
  }

  return (
    <main className="lt-auth-page">
      <Card
        className="lt-auth-card"
        title={
          <Title level={3} style={{ margin: 0 }}>
            {reset ? "重置密码" : invitation ? "接受成员邀请并设密" : "设置初始密码"}
          </Title>
        }
      >
        {!setup ? (
          <div className="lt-stack">
            <Alert tone="error" title="设密链接无效或已缺失参数，请使用管理员提供的完整链接" />
            <Button variant="outline" onClick={() => navigate("/login", { replace: true })}>
              返回登录
            </Button>
          </div>
        ) : (
          <Form onSubmit={onSubmit} className="lt-stack">
            {error && <Alert tone="error" title={error} />}
            <Form.Item label="新密码（8–128 位）" required>
              <Input.Password
                name="password"
                autoComplete="new-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
              />
            </Form.Item>
            <Form.Item label="确认密码" required>
              <Input.Password
                name="confirm"
                autoComplete="new-password"
                value={confirm}
                onChange={(e) => setConfirm(e.target.value)}
              />
            </Form.Item>
            <Button type="submit" variant="solid" tone="accent" loading={submitting}>
              保存密码
            </Button>
          </Form>
        )}
      </Card>
    </main>
  );
}
