import * as React from "react";
import { Alert, Button, Card, Form, Input, Status, Text, Title } from "@bixlab/mtone";
import { api, errorMessage, originHeader, type SessionInfo } from "../../lib/api";
import { runtimeLabel, useSession } from "./session";
import { changePasswordPath, navigate } from "../../lib/navigation";

export function LoginPage({ returnTo }: { returnTo?: string }) {
  const { setSession, runtime, refreshRuntime } = useSession();
  const [email, setEmail] = React.useState("");
  const [password, setPassword] = React.useState("");
  const [submitting, setSubmitting] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  const onSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!email.trim() || !password) {
      setError("请输入邮箱和密码");
      return;
    }
    setSubmitting(true);
    try {
      const res = await api.POST("/api/session", {
        params: { header: originHeader() },
        body: { email: email.trim(), password },
      });
      if (res.data) {
        const next = res.data as SessionInfo;
        setSession(next);
        if (next.access === "change_password") {
          navigate(changePasswordPath, { replace: true });
        } else if (next.access === "complete_profile") {
          navigate("/complete-profile", { replace: true });
        } else if (next.access === "departed_read_only") {
          navigate("/profile", { replace: true });
        } else {
          navigate(returnTo ?? "/students", { replace: true });
        }
      } else {
        setError(errorMessage(res.error, "登录失败"));
      }
    } catch {
      setError("无法连接服务，请重试");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <main className="lt-auth-page">
      <Card
        className="lt-auth-card"
        title={
          <Title level={3} style={{ margin: 0 }}>
            登录 LabTrack
          </Title>
        }
      >
        <Form onSubmit={onSubmit} className="lt-stack">
          {error && <Alert tone="error" title={error} />}
          <Form.Item label="登录邮箱" required>
            <Input
              type="email"
              name="email"
              autoComplete="username"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="name@example.org"
            />
          </Form.Item>
          <Form.Item label="密码" required>
            <Input.Password
              name="password"
              autoComplete="current-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
          </Form.Item>
          <Button type="submit" variant="solid" tone="accent" loading={submitting}>
            登录
          </Button>
        </Form>
      </Card>
      <div className="lt-row" data-testid="runtime-version">
        <Status tone={runtime.status === "healthy" ? "green" : runtime.status === "database-unavailable" ? "red" : "neutral"}>
          {runtimeLabel(runtime)}
        </Status>
        {runtime.status !== "checking" && runtime.status !== "healthy" && (
          <Button size="sm" variant="ghost" onClick={() => void refreshRuntime()}>重试诊断</Button>
        )}
        {runtime.sha && (
          <Text muted code copyable={{ text: runtime.sha }}>
            {runtime.sha.slice(0, 12)}
          </Text>
        )}
      </div>
    </main>
  );
}
