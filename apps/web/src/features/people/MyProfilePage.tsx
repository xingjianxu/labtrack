import { PageLink as Link } from "../../lib/page-link";
import * as React from "react";
import {
  Alert,
  Button,
  Card,
  Form,
  Input,
  PageLayout,
  PropertyItem,
  PropertyList,
  Spinner,
  Tag,
  useToast,
} from "@bixlab/mtone";
import {
  api,
  DEGREE_LABELS,
  errorCode,
  errorMessage,
  KIND_LABELS,
  originHeader,
  ROLE_LABELS,
  type PersonView,
} from "../../lib/api";
import { AuthoredBooks } from "../results/BooksPage";
import { AuthorPublications } from "../results/PublicationsPage";
import { ResearchHistory } from "./ResearchHistory";
import { ThesisRecord } from "./ThesisRecord";
import { StudentActivity } from "./StudentActivity";
import { useSession } from "../auth/session";
import { navigate } from "../../lib/navigation";
import { canUseMyResearch } from "../../lib/route-access";
import { StudentProfileCard } from "./StudentDirectory";
import { getPerson } from "./queries";

export function MyProfilePage() {
  const { session } = useSession();
  const toast = useToast();
  const [person, setPerson] = React.useState<PersonView | null>(null);
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState<string | null>(null);

  const [phone, setPhone] = React.useState("");
  const [homeAddress, setHomeAddress] = React.useState("");
  const [saving, setSaving] = React.useState(false);
  const [saveError, setSaveError] = React.useState<string | null>(null);

  const load = React.useCallback(async () => {
    if (!session) return;
    setLoading(true);
    setError(null);
    try {
      if (session.access === "departed_read_only") {
        setPerson(null);
        return;
      }
      const res = await getPerson(session.effective.personId);
      if (res.data) {
        const p = res.data;
        setPerson(p);
        setPhone(p.private?.phone ?? "");
        setHomeAddress(p.private?.homeAddress ?? "");
      } else {
        setError(errorMessage(res.error, "无法读取个人档案"));
      }
    } finally {
      setLoading(false);
    }
  }, [session]);

  React.useEffect(() => {
    void load();
  }, [load]);

  const onSaveContact = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!person) return;
    setSaveError(null);
    const nextPhone = phone.trim();
    const nextAddress = homeAddress.trim();
    if (!nextPhone || !nextAddress) {
      setSaveError("手机号和家庭住址均不可为空");
      return;
    }
    setSaving(true);
    try {
      const res = await api.PATCH("/api/me/contact", {
        params: { header: originHeader() },
        body: { version: person.version, phone: nextPhone, homeAddress: nextAddress },
      });
      if (res.data) {
        const updated = res.data as PersonView;
        setPerson(updated);
        setPhone(updated.private?.phone ?? "");
        setHomeAddress(updated.private?.homeAddress ?? "");
        toast.success({ title: "联系方式已更新" });
      } else {
        if (errorCode(res.error) === "STALE_VERSION") {
          await load();
        }
        setSaveError(errorMessage(res.error, "更新失败"));
      }
    } finally {
      setSaving(false);
    }
  };

  if (!session) return null;

  return (
    <PageLayout
      title="我的资料"
      bordered={false}
      actions={
        <div className="lt-row">
          <Button variant="outline" onClick={() => navigate(`/people/${session.effective.personId}/achievements`)}>
            学术成果主页
          </Button>
          {canUseMyResearch(session) && <Link href="/my-research">我的科研</Link>}
        </div>
      }
    >
      <div className="lt-stack">
        {session.access === "departed_read_only" && (
          <Alert tone="warning" title="当前账号已离组，仅保留本人只读访问权限" />
        )}
        {error && <Alert tone="error" title={error} />}
        {loading ? (
          <Spinner label="加载资料" />
        ) : (
          <>
            <Card title="身份与档案">
              <PropertyList>
                <PropertyItem label="姓名">
                  {person?.kind === "student" ? (
                    <StudentProfileCard personId={person.id} name={person.name} />
                  ) : (
                    person?.name ?? session.effective.name
                  )}
                </PropertyItem>
                {person?.nameEn && <PropertyItem label="英文姓名">{person.nameEn}</PropertyItem>}
                <PropertyItem label="类别">{KIND_LABELS[session.effective.kind]}</PropertyItem>
                <PropertyItem label="在组状态">
                  <Tag tone={session.effective.inGroup ? "success" : "neutral"}>
                    {session.effective.inGroup ? "在组" : "已离组"}
                  </Tag>
                </PropertyItem>
                <PropertyItem label="兼任角色">
                  {session.effective.roles.length > 0 ? (
                    <div className="lt-row">
                      {session.effective.roles.map((r) => (
                        <Tag key={r} tone="info">
                          {ROLE_LABELS[r]}
                        </Tag>
                      ))}
                    </div>
                  ) : (
                    "无"
                  )}
                </PropertyItem>
                {person?.degree && (
                  <PropertyItem label="学位">{DEGREE_LABELS[person.degree]}</PropertyItem>
                )}
                {person?.enrollmentMonth && (
                  <PropertyItem label="入学年月">{person.enrollmentMonth}</PropertyItem>
                )}
                {person?.private && (
                  <>
                    <PropertyItem label="登录邮箱">{person.private.loginEmail ?? "—"}</PropertyItem>
                    <PropertyItem label="学号">{person.private.studentNumber ?? "—"}</PropertyItem>
                    <PropertyItem label="手机号">{person.private.phone ?? "—"}</PropertyItem>
                    <PropertyItem label="家庭住址">{person.private.homeAddress ?? "—"}</PropertyItem>
                  </>
                )}
              </PropertyList>
            </Card>

            {canUseMyResearch(session) && (
              <ResearchHistory personId={session.effective.personId} />
            )}
            <AuthorPublications authorId={session.effective.personId} />
            <AuthoredBooks personId={session.effective.personId} />
            {session.effective.kind === "student" && <ThesisRecord personId={session.effective.personId} />}
            {session.access === "full" && session.effective.kind === "student" && (
              <StudentActivity personId={session.effective.personId} />
            )}
            {person?.actions.includes("edit_contact") && (
              <Card title="修改联系方式">
                <Form onSubmit={onSaveContact} className="lt-stack">
                  {saveError && <Alert tone="error" title={saveError} />}
                  <div className="lt-form-grid">
                    <Form.Item label="手机号" required>
                      <Input value={phone} onChange={(e) => setPhone(e.target.value)} />
                    </Form.Item>
                    <Form.Item label="家庭住址" required>
                      <Input value={homeAddress} onChange={(e) => setHomeAddress(e.target.value)} />
                    </Form.Item>
                  </div>
                  <div className="lt-row">
                    <Button type="submit" variant="solid" tone="accent" loading={saving}>
                      保存联系方式
                    </Button>
                  </div>
                </Form>
              </Card>
            )}
          </>
        )}
      </div>
    </PageLayout>
  );
}
