import { beijingTime } from "../../lib/business-time";
import * as React from "react";
import {
  Alert,
  Button,
  DataTable,
  DatePicker,
  Empty,
  Form,
  Input,
  PageLayout,
  Select,
  Toolbar,
  type DataTableColumn,
} from "@bixlab/mtone";
import type { components, operations } from "@labtrack/api-client";
import { api, errorMessage, type PersonView } from "../../lib/api";
import { StudentProfileCard } from "../people/StudentDirectory";
import { listPeople } from "../people/queries";

type AuditQuery = operations["listAuditEvents"];
type Filter = Omit<NonNullable<AuditQuery["parameters"]["query"]>, "beforeId" | "limit">;
type AuditPageResult = AuditQuery["responses"][200]["content"]["application/json"];
type Event = components["schemas"]["Event"];

export function AuditPage() {
  const [filter, setFilter] = React.useState<Filter>({});
  const [results, setResults] = React.useState<AuditPageResult & {
    applied: Filter;
    page: number;
  }>({ applied: {}, items: [], nextBeforeId: null, page: 1 });
  const [people, setPeople] = React.useState<PersonView[]>([]);
  const [error, setError] = React.useState("");
  const [busy, setBusy] = React.useState(true);
  const { applied, items, nextBeforeId, page } = results;

  async function search(query: Filter, next?: { beforeId: string; page: number }) {
    setBusy(true);
    setError("");
    try {
      const res = await api.GET("/api/admin/audit", {
        params: { query: { ...query, beforeId: next?.beforeId } },
      });
      if (res.error) throw new Error(errorMessage(res.error));
      const { items: fetchedItems, nextBeforeId: cursor } = res.data;
      setResults((previous) => ({
        applied: query,
        items: next ? [...previous.items, ...fetchedItems] : fetchedItems,
        nextBeforeId: cursor,
        page: next?.page ?? 1,
      }));
    } catch (err) {
      setError(err instanceof Error ? err.message : "查询失败");
    } finally {
      setBusy(false);
    }
  }

  function changePage(nextPage: number, pageSize: number) {
    if (busy || nextPage === page) return;
    // Fetch before entering the last loaded page so it can display a full page and enable Next.
    if (nextBeforeId && nextPage * pageSize >= items.length) {
      void search(applied, { beforeId: nextBeforeId, page: nextPage });
    } else {
      setError("");
      setResults((previous) => ({ ...previous, page: nextPage }));
    }
  }

  React.useEffect(() => {
    void search({});
    void listPeople().then((res) => {
      if (res.data) setPeople(res.data);
    });
  }, []);
  const accountOptions = people.flatMap((p) =>
    p.account
      ? [
          {
            value: p.account.id,
            label: `${p.name} · ${p.private?.loginEmail ?? p.account.id}`,
          },
        ]
      : [],
  );
  const byAccountId = new Map(
    people.flatMap((p) => (p.account ? [[p.account.id, p] as const] : [])),
  );
  const byPersonId = new Map(people.map((p) => [p.id, p]));
  const display = (id: string | null) => {
    if (!id) return "—";
    const accountPerson = byAccountId.get(id);
    if (accountPerson) {
      const suffix = accountPerson.private?.loginEmail ?? id;
      return accountPerson.kind === "student" ? (
        <>
          <StudentProfileCard personId={accountPerson.id} name={accountPerson.name} />
          {` · ${suffix}`}
        </>
      ) : (
        `${accountPerson.name} · ${suffix}`
      );
    }
    const directPerson = byPersonId.get(id);
    if (directPerson?.kind === "student") {
      return <StudentProfileCard personId={directPerson.id} name={directPerson.name} />;
    }
    return id;
  };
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
      render: (_, event) => <time dateTime={event.occurredAt} title="北京时间">{beijingTime(event.occurredAt, true)}</time>,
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
        // mtone DatePicker exposes invalid text through aria-invalid.
        const invalidTime = event.currentTarget.querySelector<HTMLInputElement>(
          '.lt-audit-date-filter input[aria-invalid="true"]',
        );
        if (invalidTime) {
          invalidTime.focus();
          return;
        }
        if (!busy) void search(filter);
      }}
    >
      <Toolbar
        aria-label="日志筛选"
        start={
          <>
            <Select
              label="记录类别"
              placeholder="记录类别"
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
            <Select
              label="结果"
              placeholder="结果"
              clearable
              value={filter.result ?? null}
              options={[
                { value: "success", label: "成功" },
                { value: "denied", label: "拒绝" },
              ]}
              onValueChange={(v) =>
                setFilter({ ...filter, result: (v as Filter["result"]) || undefined })
              }
            />
            {(
              [
                ["realAccountId", "真实操作者"],
                ["effectiveAccountId", "有效操作者"],
              ] as const
            ).map(([key, label]) => (
              <Select
                key={key}
                label={label}
                placeholder={label}
                clearable
                searchable
                value={filter[key] ?? null}
                options={accountOptions}
                onValueChange={(v) =>
                  setFilter({ ...filter, [key]: v || undefined })
                }
              />
            ))}
            <Input
              aria-label="目标 ID"
              placeholder="目标 ID"
              value={filter.targetId ?? ""}
              onChange={(e) =>
                setFilter({ ...filter, targetId: e.target.value || undefined })
              }
            />
            {(
              [
                ["from", "开始时间"],
                ["until", "截止时间"],
              ] as const
            ).map(([key, label]) => (
              <DatePicker
                key={key}
                className="lt-audit-date-filter"
                label={label}
                placeholder={label}
                precision="datetime"
                onValueChange={(value) =>
                  setFilter({
                    ...filter,
                    [key]: value ? new Date(value + "+08:00").toISOString() : undefined,
                  })
                }
              />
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
    <PageLayout title="登录与操作日志" bordered={false}>
      <DataTable
        rowKey="id"
        dataSource={items}
        columns={columns}
        scroll={{ x: "max-content" }}
        toolbar={toolbar}
        pagination={items.length > 0 && {
          current: page,
          showTotal: () => null,
          onChange: changePage,
          disabled: busy,
        }}
        loading={busy}
        empty={error ? "" : <Empty title="没有符合条件的日志" />}
      />
    </PageLayout>
  );
}
