import { beijingTime } from "../../lib/business-time";
import * as React from "react";
import { Alert, Button, Card, Form, Input, Link, PageLayout, Table, Text } from "@bixlab/mtone";
import type { operations } from "@labtrack/api-client";
import { api, errorMessage, originHeader } from "../../lib/api";
import { useStudentDirectory } from "./StudentDirectory";

type Preview = operations["previewBatchAccounts"]["responses"][200]["content"]["application/json"];
type Accounts = operations["commitBatchAccounts"]["responses"][201]["content"]["application/json"]["accounts"];

export function BatchAccountsPage() {
  const { invalidate: invalidateStudentDirectory } = useStudentDirectory();
  const [file, setFile] = React.useState<File>();
  const [report, setReport] = React.useState<Preview>();
  const [csv, setCsv] = React.useState("");
  const [accounts, setAccounts] = React.useState<Accounts>();
  const [error, setError] = React.useState("");
  const [busy, setBusy] = React.useState(false);

  async function preview(event: React.FormEvent) {
    event.preventDefault();
    if (!file) return;
    setBusy(true); setError(""); setReport(undefined); setCsv(""); setAccounts(undefined);
    try {
      const text = new TextDecoder("utf-8", { fatal: true }).decode(await file.arrayBuffer());
      const result = await api.POST("/api/admin/batch-accounts/preview", {
        params: { header: originHeader() }, body: { csv: text },
      });
      if (!result.data) throw new Error(errorMessage(result.error));
      setReport(result.data);
      if (result.data.valid) setCsv(text);
    } catch (err) {
      setError(err instanceof TypeError ? "无法读取 UTF-8 文件或连接服务器" : errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  async function submit() {
    setBusy(true); setError("");
    try {
      const result = await api.POST("/api/admin/batch-accounts", {
        params: { header: originHeader() }, body: { csv },
      });
      if (!result.data) {
        if (result.error && "report" in result.error) {
          setReport(result.error.report);
          setCsv("");
        }
        throw new Error(errorMessage(result.error));
      }
      setAccounts(result.data.accounts);
      setReport(undefined); setCsv("");
      invalidateStudentDirectory();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }
  function download() {
    const blob = new Blob([JSON.stringify(accounts, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url; link.download = "成员设密链接.json"; link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  return <PageLayout title="批量开户">
    <div className="lt-stack">
      <Card title="成员 CSV" extra={<Link href="/api/admin/batch-accounts/template" download>下载模板</Link>}>
        <Form className="lt-stack" onSubmit={preview}>
          <Text>已有档案填写人员标识，新成员留空并填写姓名。类别填写 student（学生）或 advisor（导师）。</Text>
          <Form.Item label="UTF-8 CSV 文件" required>
            <Input type="file" accept=".csv,text/csv" required disabled={busy} onChange={event => {
              setFile(event.target.files?.[0]); setReport(undefined); setAccounts(undefined); setCsv(""); setError("");
            }} />
          </Form.Item>
          <Button type="submit" disabled={!file || busy}>预检文件</Button>
        </Form>
      </Card>
      {error && <Alert tone="error" title={error} />}
      {report && <Card title="预检结果">
        <div className="lt-stack">
          {report.valid ? <>
            <Text>{report.rows.length} 行通过预检</Text>
            <Button variant="solid" tone="accent" disabled={busy} onClick={() => void submit()}>提交整批开户</Button>
          </> : report.rows.filter(row => row.errors.length).map(row =>
            <Alert key={row.line} tone="error" title={`第 ${row.line} 行 · ${row.errors.map(e => e.message).join("、")}`} />)}
        </div>
      </Card>}
      {accounts && <Card title={`已开通 ${accounts.length} 个账号`} extra={<Button onClick={download}>导出设密链接</Button>}>
        <Table><thead><tr><th>行号</th><th>登录邮箱</th><th>有效至</th><th>设密链接</th></tr></thead>
          <tbody>{accounts.map(account => <tr key={account.personId}>
            <td>{account.line}</td><td>{account.email}</td><td>{beijingTime(account.expiresAt, true)}</td>
            <td><Text copyable={{ text: account.setupUrl }}>复制链接</Text></td>
          </tr>)}</tbody>
        </Table>
      </Card>}
    </div>
  </PageLayout>;
}
