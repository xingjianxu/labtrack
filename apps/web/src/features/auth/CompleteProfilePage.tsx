import * as React from "react";
import { Alert, Button, Card, Form, Input, Select, Spinner, Title } from "@bixlab/mtone";
import {
  api,
  DEGREE_LABELS,
  errorCode,
  errorMessage,
  originHeader,
  type DegreeName,
  type PersonView,
} from "../../lib/api";
import { useSession } from "./session";
import { navigate } from "../../lib/navigation";

const DEGREE_OPTIONS: Array<{ value: DegreeName; label: string }> = [
  { value: "bachelor", label: DEGREE_LABELS.bachelor },
  { value: "academic_master", label: DEGREE_LABELS.academic_master },
  { value: "professional_master", label: DEGREE_LABELS.professional_master },
  { value: "phd", label: DEGREE_LABELS.phd },
];

export function CompleteProfilePage() {
  const { refreshSession, logout } = useSession();
  const [profile, setProfile] = React.useState<PersonView | null>(null);
  const [loading, setLoading] = React.useState(true);
  const [name, setName] = React.useState("");
  const [studentNumber, setStudentNumber] = React.useState("");
  const [degree, setDegree] = React.useState<DegreeName | null>(null);
  const [enrollmentMonth, setEnrollmentMonth] = React.useState("");
  const [phone, setPhone] = React.useState("");
  const [homeAddress, setHomeAddress] = React.useState("");
  const [submitting, setSubmitting] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  const load = React.useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await api.GET("/api/me/student-profile");
      if (res.data) {
        const p = res.data as PersonView;
        setProfile(p);
        setName(p.name);
        setStudentNumber(p.private?.studentNumber ?? "");
        setDegree(p.degree);
        setEnrollmentMonth(p.enrollmentMonth ?? "");
        setPhone(p.private?.phone ?? "");
        setHomeAddress(p.private?.homeAddress ?? "");
      } else {
        setError(errorMessage(res.error, "无法读取个人资料"));
      }
    } finally {
      setLoading(false);
    }
  }, []);

  React.useEffect(() => {
    void load();
  }, [load]);

  const onSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!profile) return;
    setError(null);
    if (!degree) {
      setError("请选择学位");
      return;
    }
    if (!/^[0-9]{4}-(0[1-9]|1[0-2])$/.test(enrollmentMonth.trim())) {
      setError("入学年月格式应为 YYYY-MM（例如 2026-09）");
      return;
    }
    setSubmitting(true);
    try {
      const res = await api.PUT("/api/me/student-profile", {
        params: { header: originHeader() },
        body: {
          version: profile.version,
          name: name.trim(),
          studentNumber: studentNumber.trim(),
          degree,
          enrollmentMonth: enrollmentMonth.trim(),
          phone: phone.trim(),
          homeAddress: homeAddress.trim(),
        },
      });
      if (res.data) {
        await refreshSession();
        navigate("/students", { replace: true });
      } else {
        const code = errorCode(res.error);
        if (code === "STALE_VERSION") {
          await load();
        }
        setError(errorMessage(res.error, "保存失败"));
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <main className="lt-auth-page">
      <Card
        className="lt-auth-card lt-auth-card--wide"
        title={
          <Title level={3} style={{ margin: 0 }}>
            补齐学生资料
          </Title>
        }
        extra={
          <Button
            variant="ghost"
            size="sm"
            onClick={async () => {
              try {
                await logout();
                navigate("/login", { replace: true });
              } catch (error) {
                setError(error instanceof Error ? error.message : "退出登录失败，请重试");
              }
            }}
          >
            退出登录
          </Button>
        }
      >
        {loading ? (
          <Spinner label="加载资料" />
        ) : (
          <Form onSubmit={onSubmit} className="lt-stack">
            {error && <Alert tone="error" title={error} />}
            <div className="lt-form-grid">
              <Form.Item label="姓名" required>
                <Input value={name} onChange={(e) => setName(e.target.value)} />
              </Form.Item>
              <Form.Item label="学号" required>
                <Input value={studentNumber} onChange={(e) => setStudentNumber(e.target.value)} />
              </Form.Item>
              <Form.Item label="学位" required>
                <Select
                  options={DEGREE_OPTIONS}
                  value={degree}
                  onValueChange={(v) => setDegree(v as DegreeName | null)}
                  placeholder="选择学位"
                />
              </Form.Item>
              <Form.Item label="入学年月（YYYY-MM）" required>
                <Input
                  value={enrollmentMonth}
                  onChange={(e) => setEnrollmentMonth(e.target.value)}
                  placeholder="2026-09"
                />
              </Form.Item>
              <Form.Item label="手机号" required>
                <Input value={phone} onChange={(e) => setPhone(e.target.value)} />
              </Form.Item>
              <Form.Item label="家庭住址" required>
                <Input value={homeAddress} onChange={(e) => setHomeAddress(e.target.value)} />
              </Form.Item>
            </div>
            <div className="lt-row">
              <Button type="submit" variant="solid" tone="accent" loading={submitting}>
                提交并进入系统
              </Button>
            </div>
          </Form>
        )}
      </Card>
    </main>
  );
}
