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
import { api, errorMessage } from "../../lib/api";
import { listPeople } from "../people/queries";

type AuditQuery = operations["listAuditEvents"];
type Filter = Omit<NonNullable<AuditQuery["parameters"]["query"]>, "beforeId" | "limit">;
type AuditPageResult = AuditQuery["responses"][200]["content"]["application/json"];
type Event = components["schemas"]["Event"];
const PAGE_SIZE = 20;

export function AuditPage() {
  const [filter, setFilter] = React.useState<Filter>({});
  const [results, setResults] = React.useState<{
    applied: Filter;
    pages: AuditPageResult[];
    page: number;
  }>({ applied: {}, pages: [], page: 1 });
  const [people, setPeople] = React.useState<
    Array<{ value: string; label: string }>
  >([]);
  const [error, setError] = React.useState("");
  const [busy, setBusy] = React.useState(true);
  const { applied, pages, page } = results;
  const lastPage = pages.at(-1);
  // Allow one more page while the server supplies a cursor.
  const paginationTotal = lastPage
    ? (pages.length - 1) * PAGE_SIZE + lastPage.items.length + Number(lastPage.nextBeforeId !== null)
    : 0;

  async function search(query: Filter, beforeId?: string) {
    setBusy(true);
    setError("");
    try {
      const res = await api.GET("/api/admin/audit", {
        params: { query: { ...query, beforeId, limit: PAGE_SIZE } },
      });
      if (res.error) throw new Error(errorMessage(res.error));
      setResults((previous) =>
        beforeId
          ? { applied: query, pages: [...previous.pages, res.data], page: previous.pages.length + 1 }
          : { applied: query, pages: [res.data], page: 1 },
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "查询失败");
    } finally {
      setBusy(false);
    }
  }

  function changePage(nextPage: number) {
    if (busy || nextPage === page) return;
    if (nextPage <= pages.length) {
      setError("");
      setResults({ ...results, page: nextPage });
    } else if (lastPage?.nextBeforeId) {
      void search(applied, lastPage.nextBeforeId);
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
                options={people}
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
                    [key]: value ? new Date(value).toISOString() : undefined,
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
        dataSource={pages[page - 1]?.items}
        columns={columns}
        scroll={{ x: "max-content" }}
        toolbar={toolbar}
        manual
        pagination={paginationTotal > 0 && {
          current: page,
          pageSize: PAGE_SIZE,
          total: paginationTotal,
          showTotal: () => null,
          onPageChange: changePage,
          disabled: busy,
        }}
        loading={busy}
        empty={error ? "" : <Empty title="没有符合条件的日志" />}
      />
    </PageLayout>
  );
}
