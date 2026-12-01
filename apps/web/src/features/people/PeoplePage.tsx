import { navigate } from "../../router";
import * as React from "react";
import type { operations } from "@labtrack/api-client";
import {
  Alert,
  Button,
  Dialog,
  Empty,
  Form,
  Input,
  Link,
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
  type Direction,
  type PersonKind,
  type PersonView,
  type RoleName,
} from "../../api";
import { useSession } from "../../auth";
import { DEGREES, PERSON_KINDS, PersonEditorDialog } from "./PersonEditorDialog";

type Filters = NonNullable<operations["listPeople"]["parameters"]["query"]>;

const ALL_ROLES: RoleName[] = ["admin", "secretary"];

export function PeoplePage() {
  const { session, refreshSession } = useSession();
  const toast = useToast();
  const actor = session?.effective;
  const canManageGroup = actor?.kind === "advisor" || Boolean(actor?.roles.includes("admin"));
  const canCreate = canManageGroup || Boolean(actor?.roles.includes("secretary"));

  const [people, setPeople] = React.useState<PersonView[]>([]);
  const [filters, setFilters] = React.useState<Filters>({});
  const [query, setQuery] = React.useState<Filters>({});
  const [advisors, setAdvisors] = React.useState<PersonView[]>([]);
  const [directions, setDirections] = React.useState<Direction[]>([]);
  const [filterError, setFilterError] = React.useState<string>();
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState<string | null>(null);

  const [createOpen, setCreateOpen] = React.useState(false);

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

  const loadPeople = React.useCallback(async (signal?: AbortSignal) => {
    setLoading(true);
    setError(null);
    try {
      const res = await api.GET("/api/people", { params: { query }, signal });
      if (signal?.aborted) return;
      if (res.data) setPeople(res.data);
      else setError(errorMessage(res.error, "无法读取成员列表"));
    } catch {
      if (!signal?.aborted) setError("无法读取成员列表");
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, [query]);

  React.useEffect(() => {
    const controller = new AbortController();
    void loadPeople(controller.signal);
    return () => controller.abort();
  }, [loadPeople]);

  React.useEffect(() => {
    const controller = new AbortController();
    void Promise.all([
      api.GET("/api/people", { params: { query: { kind: "advisor" } }, signal: controller.signal }),
      api.GET("/api/directions", { signal: controller.signal }),
    ]).then(([peopleResponse, directionsResponse]) => {
      if (controller.signal.aborted) return;
      if (peopleResponse.data) setAdvisors(peopleResponse.data);
      if (directionsResponse.data) setDirections(directionsResponse.data);
      if (!peopleResponse.data || !directionsResponse.data) {
        setFilterError(errorMessage(peopleResponse.error ?? directionsResponse.error, "无法读取导师或研究方向"));
      }
    }).catch(() => {
      if (!controller.signal.aborted) setFilterError("无法读取导师或研究方向");
    });
    return () => controller.abort();
  }, []);

  const advisorNames = new Map(advisors.map(({ id, name }) => [id, name]));
  const directionNames = new Map(directions.map(({ id, name }) => [id, name]));
  const showPrivateColumns = people.some((p) => p.private !== undefined);
  const showAccountColumns = people.some((p) => p.account !== undefined);

  function filter<K extends keyof Filters>(key: K, value: Filters[K]) {
    setFilters((prior) => ({ ...prior, [key]: value }));
  }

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
        await loadPeople();
      } else {
        if (errorCode(res.error) === "STALE_VERSION") {
          await loadPeople();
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
        await Promise.all([loadPeople(), refreshSession()]);
      } else {
        if (errorCode(res.error) === "STALE_VERSION") {
          await loadPeople();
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
      actions={canCreate && (
        <div className="lt-row">
          {actor?.roles.includes("admin") && <Button onClick={() => navigate("/people/batch-accounts")}>批量开户</Button>}
          <Button variant="solid" tone="accent" onClick={() => setCreateOpen(true)}>
            {canManageGroup ? "新建人员" : "补建外部作者"}
          </Button>
        </div>
      )}
    >
      <div className="lt-stack">
        <Form className="lt-row" onSubmit={(event) => {
          event.preventDefault();
          setQuery({ ...filters, name: filters.name?.trim() || undefined });
        }}>
          <Input aria-label="按姓名筛选" placeholder="按姓名筛选" value={filters.name ?? ""}
            onChange={(event) => filter("name", event.target.value)} />
          <Select label="类别" placeholder="类别" options={PERSON_KINDS} clearable
            value={filters.kind ?? null} onValueChange={(value) => filter("kind", (value ?? undefined) as PersonKind | undefined)} />
          <Select label="在组状态" placeholder="在组状态" clearable
            options={[{ value: "true", label: "在组" }, { value: "false", label: "离组 / 外部" }]}
            value={filters.inGroup === undefined ? null : String(filters.inGroup)}
            onValueChange={(value) => filter("inGroup", value === null ? undefined : value === "true")} />
          <Select label="学位" placeholder="学位" options={DEGREES} clearable
            value={filters.degree ?? null} onValueChange={(value) => filter("degree", (value ?? undefined) as DegreeName | undefined)} />
          <Select label="指导导师" placeholder="指导导师" clearable searchable
            options={advisors.map(({ id, name }) => ({ value: id, label: `${name} · ${id.slice(0, 8)}` }))}
            value={filters.advisorId ?? null} onValueChange={(value) => filter("advisorId", value ?? undefined)} />
          <Select label="研究方向" placeholder="研究方向" clearable searchable
            options={directions.map(({ id, name }) => ({ value: id, label: name }))}
            value={filters.directionId ?? null} onValueChange={(value) => filter("directionId", value ?? undefined)} />
          <Button type="submit" variant="outline">筛选</Button>
          {Object.values(query).some((value) => value !== undefined) && (
            <Button variant="ghost" onClick={() => { setFilters({}); setQuery({}); }}>重置</Button>
          )}
        </Form>
        {filterError && <Alert tone="error" title={filterError} />}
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
                  <th>研究方向</th>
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
                        <Link href={`/people/${person.id}`}>{person.name}</Link>
                        <Text muted code>
                          {person.id.slice(0, 8)}
                        </Text>
                      </div>
                      {person.affiliation && <Text muted>{person.affiliation}</Text>}
                    </td>
                    <td>{KIND_LABELS[person.kind]}</td>
                    <td>
                      {person.kind === "external" ? "—" : (
                        <Tag tone={person.inGroup ? "success" : "neutral"}>
                          {person.inGroup ? "在组" : "已离组"}
                        </Tag>
                      )}
                    </td>
                    <td>{person.advisorId ? (advisorNames.get(person.advisorId) ?? "—") : "—"}</td>
                    <td>{person.directionId && directionNames.has(person.directionId) ? (
                      <Link href={`/directions/${person.directionId}`}>{directionNames.get(person.directionId)}</Link>
                    ) : "—"}</td>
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

      {createOpen && (
        <PersonEditorDialog canManageGroup={canManageGroup} onClose={() => setCreateOpen(false)} onSaved={(person) => {
          setCreateOpen(false);
          if (person.kind === "advisor") setAdvisors((prior) => [...prior, person]);
          toast.success({ title: "人员档案已创建" });
          setFilters({});
          setQuery({});
        }} />
      )}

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
