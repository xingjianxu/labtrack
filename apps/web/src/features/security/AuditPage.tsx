import * as React from "react";
import {
  Alert,
  Button,
  DataTable,
  Empty,
  Form,
  Input,
  Select,
  Title,
  Toolbar,
  type DataTableColumn,
} from "@bixlab/mtone";
import type { components, operations } from "@labtrack/api-client";
import { api, errorMessage } from "../../lib/api";
import { listPeople } from "../people/queries";

type Filter = NonNullable<operations["listAuditEvents"]["parameters"]["query"]>;
type Event = components["schemas"]["Event"];

export function AuditPage() {
  const [filter, setFilter] = React.useState<Filter>({});
  const [applied, setApplied] = React.useState<Filter>({});
  const [people, setPeople] = React.useState<
    Array<{ value: string; label: string }>
  >([]);
  const [items, setItems] = React.useState<Event[]>([]);
  const [cursor, setCursor] = React.useState<string | null>(null);
  const [error, setError] = React.useState("");
  const [busy, setBusy] = React.useState(true);
  async function search(query: Filter, append = false) {
    setBusy(true);
    setError("");
    try {
      const res = await api.GET("/api/admin/audit", { params: { query } });
      if (res.error) throw new Error(errorMessage(res.error));
      setItems((old) =>
        append ? [...old, ...res.data.items] : res.data.items,
      );
      setCursor(res.data.nextBeforeId);
      if (!append) setApplied(query);
    } catch (err) {
      setError(err instanceof Error ? err.message : "查询失败");
    } finally {
      setBusy(false);
    }
  }
  React.useEffect(() => {
    void search({});
    void listPeople().then((res) => {
      if (res.data)
        setPeople(
          res.data.flatMap((p) =>
            p.account
              ? [
                  {
                    value: p.account.id,
                    label: `${p.name} · ${p.private?.loginEmail ?? p.account.id}`,
                  },
                ]
              : [],
          ),
        );
    });
  }, []);
  const names = new Map(people.map((p) => [p.value, p.label]));
  const display = (id: string | null) => (id ? (names.get(id) ?? id) : "—");
  const actions: Record<string, string> = {
    login: "登录",
    logout: "退出登录",
    change_password: "自主改密",
    reset_password: "重置密码",
    issue_password_reset: "发放重置链接",
    account_status: "变更启用状态",
    revoke_sessions: "强制下线",
    start_impersonation: "切换身份",
    end_impersonation: "退出切换",
    open_account: "开户",
    assign_role: "授予角色",
    remove_role: "移除角色",
  };
  const columns: DataTableColumn<Event>[] = [
    {
      key: "occurredAt",
      title: "时间",
      render: (_, event) => new Date(event.occurredAt).toLocaleString(),
    },
    {
      key: "action",
      title: "操作",
      render: (_, event) => actions[event.action] ?? event.action,
    },
    {
      key: "result",
      title: "结果",
      render: (_, event) => event.result === "success" ? "成功" : "拒绝",
    },
    {
      key: "realAccountId",
      title: "真实操作者",
      render: (_, event) => display(event.realAccountId),
    },
    {
      key: "effectiveAccountId",
      title: "有效操作者",
      render: (_, event) => display(event.effectiveAccountId),
    },
    {
      key: "targetId",
      title: "目标",
      render: (_, event) => display(event.targetId),
    },
  ];

  const toolbar = (
    <Form
      className="lt-stack lt-stack--sm"
      onSubmit={(event) => {
        event.preventDefault();
        if (!busy) void search(filter);
      }}
    >
      <Toolbar
        aria-label="日志筛选"
        start={
          <>
            <Form.Item label="记录类别">
              <Select
                clearable
                value={filter.kind ?? null}
                options={[
                  { value: "login", label: "登录" },
                  { value: "operation", label: "业务操作" },
                ]}
                onValueChange={(v) =>
                  setFilter({ ...filter, kind: (v as Filter["kind"]) || undefined })
                }
              />
            </Form.Item>
            <Form.Item label="结果">
              <Select
                clearable
                value={filter.result ?? null}
                options={[
                  { value: "success", label: "成功" },
                  { value: "denied", label: "拒绝" },
                ]}
                onValueChange={(v) =>
                  setFilter({
                    ...filter,
                    result: (v as Filter["result"]) || undefined,
                  })
                }
              />
            </Form.Item>
            {(
              [
                ["realAccountId", "真实操作者"],
                ["effectiveAccountId", "有效操作者"],
              ] as const
            ).map(([key, label]) => (
              <Form.Item label={label} key={key}>
                <Select
                  clearable
                  searchable
                  value={filter[key] ?? null}
                  options={people}
                  onValueChange={(v) =>
                    setFilter({ ...filter, [key]: v || undefined })
                  }
                />
              </Form.Item>
            ))}
            <Form.Item label="目标 ID">
              <Input
                value={filter.targetId ?? ""}
                onChange={(e) =>
                  setFilter({ ...filter, targetId: e.target.value || undefined })
                }
              />
            </Form.Item>
            {(
              [
                ["from", "开始时间"],
                ["until", "截止时间"],
              ] as const
            ).map(([key, label]) => (
              <Form.Item label={label} key={key}>
                <Input
                  type="datetime-local"
                  onChange={(e) =>
                    setFilter({
                      ...filter,
                      [key]: e.target.value
                        ? new Date(e.target.value).toISOString()
                        : undefined,
                    })
                  }
                />
              </Form.Item>
            ))}
          </>
        }
        end={
          <Button type="submit" loading={busy} variant="solid" tone="accent">
            查询
          </Button>
        }
      />
      {error && <Alert tone="error" title={error} />}
    </Form>
  );

  return (
    <div className="lt-stack">
      <Title level={2}>登录与操作日志</Title>
      <DataTable
        rowKey="id"
        dataSource={items}
        columns={columns}
        scroll={{ x: "max-content" }}
        toolbar={toolbar}
        pagination={false}
        loading={busy}
        empty={error ? "" : <Empty title="没有符合条件的日志" />}
        footer={cursor ? () => (
          <Button
            disabled={busy}
            onClick={() => void search({ ...applied, beforeId: cursor }, true)}
          >
            加载更多
          </Button>
        ) : undefined}
      />
    </div>
  );
}
