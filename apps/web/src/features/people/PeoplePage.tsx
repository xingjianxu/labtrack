import { navigate } from "../../router";
import * as React from "react";
import {
  Alert,
  Button,
  Dialog,
  Empty,
  Form,
  Input,
  PageLayout,
  Select,
  Spinner,
  Switch,
  Table,
  Tag,
  Text,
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
  type DegreeName,
  type PersonKind,
  type PersonView,
  type RoleName,
} from "../../api";
import { useSession } from "../../auth";

const KIND_OPTIONS: Array<{ value: PersonKind; label: string }> = [
  { value: "student", label: KIND_LABELS.student },
  { value: "advisor", label: KIND_LABELS.advisor },
  { value: "staff", label: KIND_LABELS.staff },
  { value: "external", label: KIND_LABELS.external },
];

const DEGREE_OPTIONS: Array<{ value: DegreeName; label: string }> = [
  { value: "bachelor", label: DEGREE_LABELS.bachelor },
  { value: "master", label: DEGREE_LABELS.master },
  { value: "phd", label: DEGREE_LABELS.phd },
];

const ALL_ROLES: RoleName[] = ["admin", "secretary"];

export function PeoplePage() {
  const { session, refreshSession } = useSession();
  const toast = useToast();
  const isAdmin = Boolean(session?.access === "full" && session.effective.roles.includes("admin"));

  const [people, setPeople] = React.useState<PersonView[]>([]);
  const [search, setSearch] = React.useState("");
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState<string | null>(null);

  // Create person modal state
  const [createOpen, setCreateOpen] = React.useState(false);
  const [newName, setNewName] = React.useState("");
  const [newKind, setNewKind] = React.useState<PersonKind>("student");
  const [newAdvisorId, setNewAdvisorId] = React.useState<string | null>(null);
  const [newStudentNumber, setNewStudentNumber] = React.useState("");
  const [newDegree, setNewDegree] = React.useState<DegreeName | null>(null);
  const [newEnrollmentMonth, setNewEnrollmentMonth] = React.useState("");
  const [newPhone, setNewPhone] = React.useState("");
  const [newHomeAddress, setNewHomeAddress] = React.useState("");
  const [createError, setCreateError] = React.useState<string | null>(null);
  const [creating, setCreating] = React.useState(false);

  // Open account modal state
  const [openTarget, setOpenTarget] = React.useState<PersonView | null>(null);
  const [accountEmail, setAccountEmail] = React.useState("");
  const [openError, setOpenError] = React.useState<string | null>(null);
  const [opening, setOpening] = React.useState(false);
  const [setupResult, setSetupResult] = React.useState<{ setupUrl: string; expiresAt: string } | null>(null);

  // Role management modal state
  const [roleTarget, setRoleTarget] = React.useState<PersonView | null>(null);
  const [roleError, setRoleError] = React.useState<string | null>(null);
  const [roleBusy, setRoleBusy] = React.useState<RoleName | null>(null);

  const loadPeople = React.useCallback(async (query?: string) => {
    setLoading(true);
    setError(null);
    try {
      const res = await api.GET("/api/people", {
        params: query?.trim() ? { query: { name: query.trim() } } : {},
      });
      if (res.data) {
        setPeople(res.data as PersonView[]);
      } else {
        setError(errorMessage(res.error, "无法读取成员列表"));
      }
    } finally {
      setLoading(false);
    }
  }, []);

  React.useEffect(() => {
    void loadPeople();
  }, [loadPeople]);

  const advisorOptions = React.useMemo(
    () =>
      people
        .filter((p) => p.kind === "advisor" && p.inGroup)
        .map((p) => ({ value: p.id, label: p.name })),
    [people],
  );

  const advisorNameMap = React.useMemo(() => {
    const map = new Map<string, string>();
    for (const p of people) {
      map.set(p.id, p.name);
    }
    return map;
  }, [people]);

  const showPrivateColumns = people.some((p) => p.private !== undefined);
  const showAccountColumns = people.some((p) => p.account !== undefined);

  const resetCreateForm = () => {
    setNewName("");
    setNewKind("student");
    setNewAdvisorId(null);
    setNewStudentNumber("");
    setNewDegree(null);
    setNewEnrollmentMonth("");
    setNewPhone("");
    setNewHomeAddress("");
    setCreateError(null);
  };

  const handleCreatePerson = async (e: React.FormEvent) => {
    e.preventDefault();
    setCreateError(null);
    if (!newName.trim()) {
      setCreateError("请填写姓名");
      return;
    }
    setCreating(true);
    try {
      const body: Record<string, unknown> = {
        name: newName.trim(),
        kind: newKind,
      };
      if (newKind === "student") {
        if (newAdvisorId) body.advisorId = newAdvisorId;
        if (newStudentNumber.trim()) body.studentNumber = newStudentNumber.trim();
        if (newDegree) body.degree = newDegree;
        if (newEnrollmentMonth.trim()) body.enrollmentMonth = newEnrollmentMonth.trim();
      }
      if (newPhone.trim()) body.phone = newPhone.trim();
      if (newHomeAddress.trim()) body.homeAddress = newHomeAddress.trim();

      const res = await api.POST("/api/people", {
        params: { header: originHeader() },
        body: body as {
          name: string;
          kind: PersonKind;
          advisorId?: string;
          studentNumber?: string;
          degree?: DegreeName;
          enrollmentMonth?: string;
          phone?: string;
          homeAddress?: string;
        },
      });
      if (res.data) {
        setCreateOpen(false);
        resetCreateForm();
        toast.success({ title: "人员档案已创建" });
        await loadPeople(search);
      } else {
        setCreateError(errorMessage(res.error, "创建档案失败"));
      }
    } finally {
      setCreating(false);
    }
  };

  const handleOpenAccount = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!openTarget) return;
    setOpenError(null);
    if (!accountEmail.trim()) {
      setOpenError("请填写登录邮箱");
      return;
    }
    setOpening(true);
    try {
      const res = await api.POST("/api/admin/accounts", {
        params: { header: originHeader() },
        body: {
          personId: openTarget.id,
          personVersion: openTarget.version,
          email: accountEmail.trim(),
        },
      });
      if (res.data) {
        setSetupResult({ setupUrl: res.data.setupUrl, expiresAt: res.data.expiresAt });
        toast.success({ title: "账号已开通" });
        await loadPeople(search);
      } else {
        if (errorCode(res.error) === "STALE_VERSION") {
          await loadPeople(search);
        }
        setOpenError(errorMessage(res.error, "开户失败"));
      }
    } finally {
      setOpening(false);
    }
  };

  const handleToggleRole = async (role: RoleName, enabled: boolean) => {
    if (!roleTarget?.account) return;
    setRoleError(null);
    setRoleBusy(role);
    try {
      const accountId = roleTarget.account.id;
      const version = roleTarget.account.version;
      const res = enabled
        ? await api.PUT("/api/admin/accounts/{accountId}/roles/{role}", {
            params: {
              header: originHeader(),
              path: { accountId, role },
              query: { version },
            },
          })
        : await api.DELETE("/api/admin/accounts/{accountId}/roles/{role}", {
            params: {
              header: originHeader(),
              path: { accountId, role },
              query: { version },
            },
          });
      if (res.data) {
        const updatedAccount = res.data as NonNullable<PersonView["account"]>;
        setRoleTarget((prev) => (prev ? { ...prev, account: updatedAccount } : null));
        await Promise.all([loadPeople(search), refreshSession()]);
      } else {
        if (errorCode(res.error) === "STALE_VERSION") {
          await loadPeople(search);
        }
        setRoleError(errorMessage(res.error, "更新角色失败"));
      }
    } finally {
      setRoleBusy(null);
    }
  };

  return (
    <PageLayout
      title="成员名册"
      bordered={false}
      actions={
        <div className="lt-row">
          <Input.Search
            placeholder="按姓名筛选"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            onSearch={(val) => {
              void loadPeople(val);
            }}
            allowClear
            onClear={() => {
              setSearch("");
              void loadPeople("");
            }}
          />
          {isAdmin && (
            <Button
              variant="solid"
              tone="accent"
              onClick={() => {
                resetCreateForm();
                setCreateOpen(true);
              }}
            >
              新建人员
            </Button>
          )}
        </div>
      }
    >
      <div className="lt-stack">
        {error && <Alert tone="error" title={error} />}
        {loading ? (
          <Spinner label="加载成员" />
        ) : people.length === 0 ? (
          <Empty title="暂无成员档案" />
        ) : (
          <div className="lt-table-wrap">
            <Table bordered highlightOnHover>
              <thead>
                <tr>
                  <th>姓名</th>
                  <th>类别</th>
                  <th>状态</th>
                  <th>指导导师</th>
                  <th>学位 / 入学</th>
                  {showPrivateColumns && (
                    <>
                      <th>登录邮箱</th>
                      <th>学号</th>
                      <th>手机号</th>
                      <th>家庭住址</th>
                    </>
                  )}
                  {showAccountColumns && (
                    <>
                      <th>账号与角色</th>
                      <th>操作</th>
                    </>
                  )}
                </tr>
              </thead>
              <tbody>
                {people.map((person) => (
                  <tr key={person.id}>
                    <td>
                      <div className="lt-row">
                        <Text strong>{person.name}</Text>
                        <Text muted code>
                          {person.id.slice(0, 8)}
                        </Text>
                      </div>
                    </td>
                    <td>{KIND_LABELS[person.kind]}</td>
                    <td>
                      <Tag tone={person.inGroup ? "success" : "neutral"}>
                        {person.inGroup ? "在组" : "离组 / 外部"}
                      </Tag>
                    </td>
                    <td>{person.advisorId ? (advisorNameMap.get(person.advisorId) ?? "—") : "—"}</td>
                    <td>
                      {[person.degree ? DEGREE_LABELS[person.degree] : null, person.enrollmentMonth]
                        .filter(Boolean)
                        .join(" · ") || "—"}
                    </td>
                    {showPrivateColumns && (
                      <>
                        <td>{person.private?.loginEmail ?? "—"}</td>
                        <td>{person.private?.studentNumber ?? "—"}</td>
                        <td>{person.private?.phone ?? "—"}</td>
                        <td>{person.private?.homeAddress ?? "—"}</td>
                      </>
                    )}
                    {showAccountColumns && (
                      <>
                        <td>
                          {person.account ? (
                            <div className="lt-row">
                              <Tag tone={person.account.enabled === false ? "neutral" : "processing"}>{person.account.enabled === false ? "已禁用" : "已开户"}</Tag>
                              {person.account.roles.map((r) => (
                                <Tag key={r} tone="info">
                                  {ROLE_LABELS[r]}
                                </Tag>
                              ))}
                            </div>
                          ) : (
                            <Text muted>未开户</Text>
                          )}
                        </td>
                        <td>
                          <div className="lt-row">
                            {person.actions.includes("open_account") && (
                              <Button
                                size="sm"
                                variant="outline"
                                onClick={() => {
                                  setOpenTarget(person);
                                  setAccountEmail("");
                                  setOpenError(null);
                                  setSetupResult(null);
                                }}
                              >
                                开户
                              </Button>
                            )}
                            {person.account && (
                              <Button size="sm" variant="outline" onClick={() => navigate(`/people/${person.id}/account`)}>账号管理</Button>
                            )}
                            {person.actions.includes("manage_roles") && (
                              <Button
                                size="sm"
                                variant="outline"
                                onClick={() => {
                                  setRoleTarget(person);
                                  setRoleError(null);
                                }}
                              >
                                角色
                              </Button>
                            )}
                          </div>
                        </td>
                      </>
                    )}
                  </tr>
                ))}
              </tbody>
            </Table>
          </div>
        )}
      </div>

      <Dialog
        open={createOpen}
        onOpenChange={setCreateOpen}
        title="新建人员档案"
        footer={
          <div className="lt-row">
            <Button variant="ghost" onClick={() => setCreateOpen(false)}>
              取消
            </Button>
            <Button
              variant="solid"
              tone="accent"
              loading={creating}
              onClick={(e) => {
                void handleCreatePerson(e);
              }}
            >
              创建
            </Button>
          </div>
        }
      >
        <Form onSubmit={handleCreatePerson} className="lt-stack">
          {createError && <Alert tone="error" title={createError} />}
          <div className="lt-form-grid">
            <Form.Item label="姓名" required>
              <Input value={newName} onChange={(e) => setNewName(e.target.value)} />
            </Form.Item>
            <Form.Item label="类别" required>
              <Select
                options={KIND_OPTIONS}
                value={newKind}
                onValueChange={(v) => {
                  if (v) setNewKind(v as PersonKind);
                }}
              />
            </Form.Item>
            {newKind === "student" && (
              <>
                <Form.Item label="指导导师">
                  <Select
                    options={advisorOptions}
                    value={newAdvisorId}
                    onValueChange={(v) => setNewAdvisorId(v)}
                    clearable
                    placeholder="暂不指定"
                  />
                </Form.Item>
                <Form.Item label="学号">
                  <Input value={newStudentNumber} onChange={(e) => setNewStudentNumber(e.target.value)} />
                </Form.Item>
                <Form.Item label="学位">
                  <Select
                    options={DEGREE_OPTIONS}
                    value={newDegree}
                    onValueChange={(v) => setNewDegree(v as DegreeName | null)}
                    clearable
                    placeholder="暂不指定"
                  />
                </Form.Item>
                <Form.Item label="入学年月（YYYY-MM）">
                  <Input
                    value={newEnrollmentMonth}
                    onChange={(e) => setNewEnrollmentMonth(e.target.value)}
                    placeholder="2026-09"
                  />
                </Form.Item>
              </>
            )}
            <Form.Item label="手机号">
              <Input value={newPhone} onChange={(e) => setNewPhone(e.target.value)} />
            </Form.Item>
            <Form.Item label="家庭住址">
              <Input value={newHomeAddress} onChange={(e) => setNewHomeAddress(e.target.value)} />
            </Form.Item>
          </div>
        </Form>
      </Dialog>

      <Dialog
        open={openTarget !== null}
        onOpenChange={(open) => {
          if (!open) {
            setOpenTarget(null);
            setSetupResult(null);
            setOpenError(null);
          }
        }}
        title={openTarget ? `为 ${openTarget.name}（${openTarget.id.slice(0, 8)}）开户` : "直接开户"}
        footer={
          setupResult ? (
            <Button
              variant="solid"
              tone="accent"
              onClick={() => {
                setOpenTarget(null);
                setSetupResult(null);
              }}
            >
              完成
            </Button>
          ) : (
            <div className="lt-row">
              <Button variant="ghost" onClick={() => setOpenTarget(null)}>
                取消
              </Button>
              <Button
                variant="solid"
                tone="accent"
                loading={opening}
                onClick={(e) => {
                  void handleOpenAccount(e);
                }}
              >
                确认开户
              </Button>
            </div>
          )
        }
      >
        {setupResult ? (
          <div className="lt-stack">
            <Alert tone="success" title="一次性设密链接已生成，请线下交付给本人" />
            <Text code copyable={{ text: setupResult.setupUrl }}>
              {setupResult.setupUrl}
            </Text>
            <Text muted>有效期至：{new Date(setupResult.expiresAt).toLocaleString("zh-CN")}</Text>
          </div>
        ) : (
          <Form onSubmit={handleOpenAccount} className="lt-stack">
            {openError && <Alert tone="error" title={openError} />}
            <Form.Item label="登录邮箱" required>
              <Input
                type="email"
                value={accountEmail}
                onChange={(e) => setAccountEmail(e.target.value)}
                placeholder="name@example.org"
              />
            </Form.Item>
          </Form>
        )}
      </Dialog>

      <Dialog
        open={roleTarget !== null}
        onOpenChange={(open) => {
          if (!open) {
            setRoleTarget(null);
            setRoleError(null);
          }
        }}
        title={roleTarget ? `${roleTarget.name} 的兼任角色` : "管理角色"}
        footer={
          <Button variant="solid" onClick={() => setRoleTarget(null)}>
            关闭
          </Button>
        }
      >
        <div className="lt-stack">
          {roleError && <Alert tone="error" title={roleError} />}
          {roleTarget?.account &&
            ALL_ROLES.map((role) => {
              const hasRole = roleTarget.account?.roles.includes(role) ?? false;
              return (
                <Switch
                  key={role}
                  label={ROLE_LABELS[role]}
                  checked={hasRole}
                  loading={roleBusy === role}
                  disabled={roleBusy !== null}
                  onCheckedChange={(checked) => {
                    void handleToggleRole(role, checked);
                  }}
                />
              );
            })}
        </div>
      </Dialog>
    </PageLayout>
  );
}
