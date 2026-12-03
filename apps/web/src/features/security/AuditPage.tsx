import * as React from "react";
import {
  Alert,
  Button,
  Form,
  Input,
  Select,
  Table,
  Text,
  Title,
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
  const [busy, setBusy] = React.useState(false);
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
  return (
    <div className="lt-stack">
      <Title level={2}>登录与操作日志</Title>
      <Form
        className="lt-row"
        onSubmit={(e) => {
          e.preventDefault();
          void search(filter);
        }}
      >
        <Form.Item label="记录类别">
          <Select
            clearable
            value={filter.kind}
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
            value={filter.result}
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
              value={filter[key]}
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
        <Button type="submit" loading={busy}>
          查询
        </Button>
      </Form>
      {error && <Alert tone="error" title={error} />}
      <Table>
        <thead>
          <tr>
            {["时间", "操作", "结果", "真实操作者", "有效操作者", "目标"].map(
              (h) => (
                <th key={h}>{h}</th>
              ),
            )}
          </tr>
        </thead>
        <tbody>
          {items.map((event) => (
            <tr key={event.id}>
              <td>{new Date(event.occurredAt).toLocaleString()}</td>
              <td>{actions[event.action] ?? event.action}</td>
              <td>{event.result === "success" ? "成功" : "拒绝"}</td>
              <td>{display(event.realAccountId)}</td>
              <td>{display(event.effectiveAccountId)}</td>
              <td>{display(event.targetId)}</td>
            </tr>
          ))}
        </tbody>
      </Table>
      {!busy && !error && !items.length && (
        <Text muted>没有符合条件的日志</Text>
      )}
      {cursor && (
        <Button
          disabled={busy}
          onClick={() => void search({ ...applied, beforeId: cursor }, true)}
        >
          加载更多
        </Button>
      )}
    </div>
  );
}
