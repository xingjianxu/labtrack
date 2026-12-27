import { beijingTime } from "../../lib/business-time";
import { navigate } from "../../lib/navigation";
import * as React from "react";
import {
  ArrowLeftRight,
  Ban,
  KeyRound,
  Link2,
  LogOut,
  Power,
  Shield,
  UserCog,
} from "lucide-react";
import { navigationRoutes } from "../../layout/navigation-routes";
import {
  Alert,
  Button,
  DataTable,
  Dialog,
  Empty,
  Form,
  Icon,
  InlineList,
  Input,
  PageLayout,
  Popover,
  Select,
  Switch,
  Tag,
  Text,
  Toolbar,
  Tooltip,
  type DataTableColumn,
  type MenuEntry,
  useToast,
} from "@bixlab/mtone";
import {
  api,
  errorCode,
  errorMessage,
  KIND_LABELS,
  originHeader,
  ROLE_LABELS,
  type PersonKind,
  type PersonView,
  type RoleName,
} from "../../lib/api";
import { useSession } from "../auth/session";
import { PERSON_KINDS, PersonEditorDialog } from "./PersonEditorDialog";
import { PersonProfileCard } from "./PersonProfileCard";
import { useStudentDirectory } from "./StudentDirectory";
import { SetupPanel } from "./SetupPanel";
import { listDirections, listPeople, type Direction, type PeopleQuery } from "./queries";

const ALL_ROLES: RoleName[] = ["admin", "secretary"];
const SEARCH_DEBOUNCE_MS = 150;
type UserFilters = Pick<PeopleQuery, "name" | "kind">;

export function PeoplePage() {
  const { session, setSession, refreshSession, withExitGuard } = useSession();
  const { invalidate: invalidateStudentDirectory } = useStudentDirectory();
  const toast = useToast();
  const actor = session?.effective;
  const canManageGroup = actor?.kind === "advisor" || Boolean(actor?.roles.includes("admin"));
  const canCreate = canManageGroup || Boolean(actor?.roles.includes("secretary"));

  const [people, setPeople] = React.useState<PersonView[]>([]);
  const [searchText, setSearchText] = React.useState("");
  const [query, setQuery] = React.useState<UserFilters>({});
  const [page, setPage] = React.useState(1);
  const [reloadCount, reloadPeople] = React.useReducer((count: number) => count + 1, 0);
  const [advisors, setAdvisors] = React.useState<PersonView[]>([]);
  const [directions, setDirections] = React.useState<Direction[]>([]);
  const [lookupError, setLookupError] = React.useState<string>();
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

  // Account management state
  const [accountBusyId, setAccountBusyId] = React.useState<string | null>(null);
  const [resetResult, setResetResult] = React.useState<{
    person: PersonView;
    resetUrl: string;
    expiresAt: string;
  } | null>(null);
  const [setupTarget, setSetupTarget] = React.useState<PersonView | null>(null);

  const name = searchText.trim() || undefined;
  const { name: appliedName, kind } = query;
  const applyFilters = React.useCallback((next: UserFilters) => {
    setLoading(true);
    setPage(1);
    setQuery(next);
  }, []);

  React.useEffect(() => {
    if (name === appliedName) return;
    if (name === undefined) {
      applyFilters({ kind });
      return;
    }
    const timer = window.setTimeout(() => applyFilters({ name, kind }), SEARCH_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [name, appliedName, kind, applyFilters]);

  React.useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;

    async function loadPeople() {
      setLoading(true);
      setError(null);
      try {
        const res = await listPeople({ query, signal });
        if (signal.aborted) return;
        if (res.data) setPeople(res.data);
        else setError(errorMessage(res.error, "无法读取成员列表"));
      } catch {
        if (!signal.aborted) setError("无法读取成员列表");
      } finally {
        if (!signal.aborted) setLoading(false);
      }
    }

    void loadPeople();
    return () => controller.abort();
  }, [query, reloadCount]);

  React.useEffect(() => {
    const controller = new AbortController();
    void Promise.all([
      listPeople({ query: { kind: "advisor" }, signal: controller.signal }),
      listDirections({ signal: controller.signal }),
    ]).then(([peopleResponse, directionsResponse]) => {
      if (controller.signal.aborted) return;
      if (peopleResponse.data) setAdvisors(peopleResponse.data);
      if (directionsResponse.data) setDirections(directionsResponse.data);
      if (!peopleResponse.data || !directionsResponse.data) {
        setLookupError(errorMessage(peopleResponse.error ?? directionsResponse.error, "无法读取导师或研究方向"));
      }
    }).catch(() => {
      if (!controller.signal.aborted) setLookupError("无法读取导师或研究方向");
    });
    return () => controller.abort();
  }, []);

  const advisorNames = new Map(advisors.map(({ id, name }) => [id, name]));
  const directionNames = new Map(directions.map(({ id, name }) => [id, name]));
  const hasQuery = Boolean(appliedName || kind);

  function resetFilters() {
    setSearchText("");
    applyFilters({});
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
        reloadPeople();
      } else {
        if (errorCode(res.error) === "STALE_VERSION") {
          reloadPeople();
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
        reloadPeople();
        await refreshSession();
      } else {
        if (errorCode(res.error) === "STALE_VERSION") {
          reloadPeople();
        }
        setRoleError(errorMessage(res.error, "更新角色失败"));
      }
    } finally {
      setRoleBusy(null);
    }
  };

  const handleAccountAction = async (
    person: PersonView,
    action: "status" | "revoke" | "reset" | "switch",
  ) => {
    const acct = person.account;
    if (!acct || accountBusyId !== null) return;
    const own = acct.id === session?.real.accountId;
    const params = { path: { accountId: acct.id }, header: originHeader() };
    setAccountBusyId(acct.id);
    try {
      if (action === "status") {
        const res = await api.PUT("/api/admin/accounts/{accountId}/status", {
          params,
          body: { enabled: !acct.enabled, version: acct.version },
        });
        if (res.data) {
          reloadPeople();
          toast.success({ title: res.data.enabled ? "账号已启用" : "账号已禁用，原会话已撤销" });
        } else {
          if (errorCode(res.error) === "STALE_VERSION") reloadPeople();
          toast.error({ title: errorMessage(res.error, "更新账号状态失败") });
        }
      } else if (action === "revoke") {
        const res = await api.DELETE("/api/admin/accounts/{accountId}/sessions", { params });
        if (res.error) {
          toast.error({ title: errorMessage(res.error, "强制下线失败") });
        } else if (own) {
          await refreshSession();
        } else {
          toast.success({ title: "全部会话已下线" });
        }
      } else if (action === "reset") {
        const res = await api.POST("/api/admin/accounts/{accountId}/password-resets", { params });
        if (res.data) {
          setResetResult({ person, resetUrl: res.data.resetUrl, expiresAt: res.data.expiresAt });
        } else {
          toast.error({ title: errorMessage(res.error, "生成密码重置链接失败") });
        }
      } else {
        const switched = await withExitGuard(async () => {
          const res = await api.POST("/api/session/impersonation", {
            params: { header: originHeader() },
            body: { targetAccountId: acct.id },
          });
          if (res.data) {
            setSession(res.data);
          } else {
            throw new Error(errorMessage(res.error, "切换身份失败"));
          }
        });
        if (switched) navigate("/", { replace: true });
      }
    } catch (error) {
      toast.error({ title: error instanceof Error ? error.message : "账号操作失败" });
    } finally {
      setAccountBusyId(null);
    }
  };

  const buildAccountMenuItems = (person: PersonView): MenuEntry[] => {
    const acct = person.account;
    if (!acct) return [];
    const own = acct.id === session?.real.accountId;
    const busy = accountBusyId !== null;
    const items: MenuEntry[] = [];
    if (acct.enabled) {
      if (!own && !acct.roles.includes("admin")) {
        items.push({
          key: "switch",
          label: "切换至此身份",
          icon: <Icon icon={ArrowLeftRight} size="sm" />,
          disabled: busy,
          onSelect: () => {
            void handleAccountAction(person, "switch");
          },
        });
      }
      items.push(
        {
          key: "reset",
          label: "生成密码重置链接",
          icon: <Icon icon={KeyRound} size="sm" />,
          disabled: busy,
          onSelect: () => {
            void handleAccountAction(person, "reset");
          },
        },
        {
          key: "revoke",
          label: "强制下线",
          icon: <Icon icon={LogOut} size="sm" />,
          disabled: busy,
          onSelect: () => {
            void handleAccountAction(person, "revoke");
          },
        },
        {
          key: "setup",
          label: "初始设密",
          icon: <Icon icon={Link2} size="sm" />,
          disabled: busy,
          onSelect: () => setSetupTarget(person),
        },
      );
      if (!own) {
        items.push(
          { type: "divider", key: "status-divider" },
          {
            key: "status",
            label: "禁用账号",
            icon: <Icon icon={Ban} size="sm" />,
            danger: true,
            disabled: busy,
            onSelect: () => {
              void handleAccountAction(person, "status");
            },
          },
        );
      }
    } else {
      if (!own) {
        items.push({
          key: "status",
          label: "启用账号",
          icon: <Icon icon={Power} size="sm" />,
          disabled: busy,
          onSelect: () => {
            void handleAccountAction(person, "status");
          },
        });
      }
      items.push({
        key: "setup",
        label: "初始设密",
        icon: <Icon icon={Link2} size="sm" />,
        disabled: busy,
        onSelect: () => setSetupTarget(person),
      });
    }
    return items;
  };

  const columns: DataTableColumn<PersonView>[] = [
    {
      key: "name",
      title: "姓名",
      render: (_, person) => (
        <>
          <div>
            <PersonProfileCard
              person={person}
              variant="user-management"
              advisorName={person.advisorId ? advisorNames.get(person.advisorId) : undefined}
              directionName={person.directionId ? directionNames.get(person.directionId) : undefined}
            />
          </div>
          {person.affiliation && <Text muted>{person.affiliation}</Text>}
        </>
      ),
    },
    { key: "kind", title: "类别", render: (_, person) => KIND_LABELS[person.kind] },
    {
      key: "status",
      title: "状态",
      render: (_, person) => person.kind === "external" ? "—" : (
        <Tag tone={person.inGroup ? "success" : "neutral"}>
          {person.inGroup ? "在组" : "已离组"}
        </Tag>
      ),
    },
  ];
  if (people.some((person) => person.private !== undefined)) {
    columns.push({ key: "email", title: "登录邮箱", render: (_, person) => person.private?.loginEmail ?? "—" });
  }
  if (people.some((person) => person.account !== undefined)) {
    columns.push(
      {
        key: "account",
        title: "账号与角色",
        render: (_, person) => person.account ? (
          <div className="lt-row">
            <Tag tone={person.account.enabled === false ? "neutral" : "processing"}>
              {person.account.enabled === false ? "已禁用" : "已开户"}
            </Tag>
            {person.account.roles.map((role) => <Tag key={role} tone="info">{ROLE_LABELS[role]}</Tag>)}
          </div>
        ) : <Text muted>未开户</Text>,
      },
      {
        key: "actions",
        title: "操作",
        render: (_, person) => (
          <InlineList separator={InlineList.separators.none}>
            {person.actions.includes("open_account") && (
              <Button size="sm" variant="outline" onClick={() => {
                setOpenTarget(person);
                setAccountEmail("");
                setOpenError(null);
                setSetupResult(null);
              }}>
                开户
              </Button>
            )}
            {person.account && (
              <Popover.Menu
                triggerMode="hover"
                align="end"
                label={`${person.name} 账号管理`}
                trigger={
                  <Button
                    size="sm"
                    variant="ghost"
                    iconOnly
                    aria-label="账号管理"
                  >
                    <Icon icon={UserCog} size="sm" />
                  </Button>
                }
                items={buildAccountMenuItems(person)}
              />
            )}
            {person.actions.includes("manage_roles") && (
              <Tooltip content="角色">
                <Button
                  size="sm"
                  variant="ghost"
                  iconOnly
                  aria-label="角色"
                  onClick={() => {
                    setRoleTarget(person);
                    setRoleError(null);
                  }}
                >
                  <Icon icon={Shield} size="sm" />
                </Button>
              </Tooltip>
            )}
          </InlineList>
        ),
      },
    );
  }

  return (
    <PageLayout
      title={navigationRoutes.people.label}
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
        {lookupError && <Alert tone="error" title={lookupError} />}
        {error && <Alert tone="error" title={error} />}
        <DataTable
          rowKey="id"
          dataSource={loading || error ? [] : people}
          columns={columns}
          search={{ value: searchText, onChange: setSearchText }}
          scroll={{ x: "max-content" }}
          loading={{ spinning: loading, tip: "加载成员" }}
          empty={loading || error ? "" : <Empty title={hasQuery ? "没有符合筛选条件的成员" : "暂无成员档案"} />}
          pagination={{
            current: page,
            showSizeChanger: true,
            disabled: loading,
          }}
          onTableChange={({ current = 1 }, _filters, _sorter, { action }) => {
            if (action === "paginate") setPage(current);
          }}
          toolbar={
            <Toolbar
              aria-label="用户筛选"
              search={
                <div
                  onKeyDown={(event) => {
                    if (
                      event.target instanceof HTMLInputElement &&
                      event.key === "Enter" &&
                      !event.nativeEvent.isComposing &&
                      name !== appliedName
                    ) {
                      applyFilters({ name, kind });
                    }
                  }}
                >
                  <DataTable.Search label="按姓名筛选" placeholder="按姓名筛选" />
                </div>
              }
              start={
                <Select
                  label="类别"
                  placeholder="类别"
                  options={PERSON_KINDS}
                  clearable
                  value={kind ?? null}
                  onValueChange={(value) => applyFilters({ name, kind: (value ?? undefined) as PersonKind | undefined })}
                />
              }
              end={(hasQuery || searchText !== "") && <Button variant="ghost" onClick={resetFilters}>重置</Button>}
            />
          }
        />
      </div>

      {createOpen && (
        <PersonEditorDialog canManageGroup={canManageGroup} onClose={() => setCreateOpen(false)} onSaved={(person) => {
          setCreateOpen(false);
          if (person.kind === "advisor") setAdvisors((prior) => [...prior, person]);
          invalidateStudentDirectory();
          toast.success({ title: "人员档案已创建" });
          resetFilters();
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
            <Text muted>有效期至：{beijingTime(setupResult.expiresAt, true)}</Text>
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
        open={resetResult !== null}
        onOpenChange={(open) => {
          if (!open) setResetResult(null);
        }}
        title={resetResult ? `${resetResult.person.name} 密码重置链接` : "密码重置链接"}
        footer={
          <Button variant="solid" tone="accent" onClick={() => setResetResult(null)}>
            完成
          </Button>
        }
      >
        {resetResult && (
          <div className="lt-stack">
            <Alert tone="success" title="一次性密码重置链接已生成，请线下核实身份后交付本人" />
            <Text code copyable={{ text: resetResult.resetUrl }}>
              {resetResult.resetUrl}
            </Text>
            <Text muted>有效期至：{beijingTime(resetResult.expiresAt, true)}</Text>
          </div>
        )}
      </Dialog>

      <Dialog
        open={setupTarget !== null}
        onOpenChange={(open) => {
          if (!open) setSetupTarget(null);
        }}
        title={setupTarget ? `${setupTarget.name} 初始设密` : "初始设密"}
        footer={
          <Button variant="solid" onClick={() => setSetupTarget(null)}>
            关闭
          </Button>
        }
      >
        {setupTarget?.account && (
          <SetupPanel
            key={setupTarget.account.id}
            accountId={setupTarget.account.id}
            enabled={Boolean(setupTarget.account.enabled && setupTarget.inGroup)}
            embedded
          />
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
