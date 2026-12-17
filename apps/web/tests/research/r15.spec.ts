import { expect, type Locator, type Page, type Response } from "@playwright/test";
import { researchData, researchUrl, test } from "./fixtures";

type StudentFixture = {
  studentId: string;
  studentName: string;
};

type AlertFixture = StudentFixture & {
  mainTitle: string;
  weeks: [string, string];
  olderVersion: number;
  privateSummary: string;
  difficulty: string;
  conclusions: [string, string];
  exemption: StudentFixture & { topicId: string };
};

type Alert = {
  id: string;
  state: string;
  scope: string;
  reason: string;
  weeks: string[];
};

function waitForWrite(page: Page, path: string): Promise<Response> {
  return page.waitForResponse((response) => response.request().method() === "POST"
    && new URL(response.url()).pathname === `/api${path}`);
}

async function openStudent(page: Page, data: StudentFixture) {
  await page.goto(researchUrl("/students"));
  const navigation = page.getByRole("navigation", { name: "主导航" });
  await navigation.getByText("科研工作台", { exact: true }).click();
  await expect(page).toHaveURL((url) => url.pathname === "/research");
  const row = page.getByRole("row").filter({ has: page.locator(`a[href="/people/${data.studentId}"]`) });
  await row.getByRole("button", { name: `展开 ${data.studentName}`, exact: true }).click();
  return page.locator(`[data-board-student="${data.studentId}"]`);
}

function waitForAlerts(page: Page, studentId: string) {
  return page.waitForResponse((response) => {
    const url = new URL(response.url());
    return response.request().method() === "GET" && url.pathname === "/api/research/alerts"
      && url.searchParams.get("studentId") === studentId;
  });
}

async function readAlerts(loading: Promise<Response>): Promise<Alert[]> {
  const response = await loading;
  expect(response.status()).toBe(200);
  return response.json();
}

async function refreshActiveAlerts(page: Page, data: StudentFixture) {
  const loading = waitForAlerts(page, data.studentId);
  await page.reload();
  return (await readAlerts(loading)).filter((alert) => alert.state === "active");
}

async function correct(page: Page, conclusion: string, progressId: string) {
  const item = page.getByRole("listitem").filter({ has: page.getByText(conclusion, { exact: true }) });
  await item.getByRole("button", { name: "纠正进展", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "纠正进展", exact: true });
  await dialog.getByRole("combobox", { name: "进展认定", exact: true }).click();
  await page.getByRole("option", { name: "不计入进展", exact: true }).click();
  await dialog.getByRole("textbox", { name: "纠正理由", exact: true }).fill("R15 等候复核原始读数");
  const saving = waitForWrite(page, `/progress/${progressId}/corrections`);
  await dialog.getByRole("button", { name: "保存纠正", exact: true }).click();
  const response = await saving;
  expect(response.status()).toBe(200);
  expect(await response.json()).toMatchObject({ id: progressId, valid: false });
}

test("导师核对缺报和两周证据，补交及逐条纠正后刷新提醒", async ({ researchPage }) => {
  test.setTimeout(90_000);
  const data = researchData<AlertFixture>();
  const [older, newer] = data.weeks;
  const oldReport = `/reports/${data.studentId}/${older}`;
  const newReport = `/reports/${data.studentId}/${newer}`;
  const advisor = await researchPage("advisor");
  const reviewer = await researchPage("advisor");
  const student = await researchPage("browser");
  const detail = await openStudent(advisor, data);
  const alertsRegion = detail.getByRole("region", { name: "两周进展提醒", exact: true });
  const evidence = alertsRegion.getByRole("button", { name: "两周证据", exact: true });
  const evidenceRegion = alertsRegion.getByRole("region", { name: "两周证据", exact: true });
  const currentEvidence = evidenceRegion.locator(":scope > article");
  const noProgress = alertsRegion.getByText("两周暂无关键进展", { exact: true });

  await test.step("查看缺报证据中的两周日期与提交状态", async () => {
    await expect(alertsRegion.getByText("待核实进展", { exact: true })).toBeVisible();
    await expect(noProgress).toHaveCount(0);
    await evidence.click();
    await expect(currentEvidence).toHaveCount(2);
    for (const item of await currentEvidence.all()) {
      const submitted = item.getByRole("listitem").filter({
        has: advisor.getByRole("link", { name: older, exact: true }),
      });
      const missing = item.getByRole("listitem").filter({
        has: advisor.getByText(newer, { exact: true }),
      });
      await expect(submitted.getByText("已提交", { exact: true })).toBeVisible();
      await expect(missing.getByText("缺周报", { exact: true })).toBeVisible();
    }
  });

  await test.step("学生补交后，导师只看到主课题提醒，并打开对应周报", async () => {
    await student.goto(researchUrl(`/reports?weekStart=${newer}`));
    await student.locator(`a[href="${newReport}"]`).click();
    await student.getByRole("textbox", { name: "工作总结", exact: true }).fill(data.privateSummary);
    await student.getByRole("textbox", { name: "困难与指导需求", exact: true }).fill(data.difficulty);
    await student.getByRole("textbox", { name: "暂无关键进展原因", exact: true }).fill("R15 等候下一批样本");
    await student.getByRole("textbox", { name: "暂无下周安排原因", exact: true }).fill("R15 设备检修");
    const submitting = waitForWrite(student, `${newReport}/submit`);
    await student.getByRole("button", { name: "提交周报", exact: true }).click();
    const submitted = await submitting;
    expect(submitted.status()).toBe(200);
    expect(await submitted.json()).toMatchObject({ state: "submitted", weekStart: newer });

    expect(await refreshActiveAlerts(advisor, data)).toEqual([
      expect.objectContaining({ scope: "main", reason: "no_progress", weeks: [older, newer] }),
    ]);
    await expect(noProgress).toHaveCount(1);
    await expect(noProgress).toBeVisible();
    await expect(alertsRegion.getByText("待核实进展", { exact: true })).toHaveCount(0);
    await evidence.click();
    await expect(currentEvidence).toHaveCount(1);
    await expect(currentEvidence.getByRole("link", { name: "主课题", exact: true })).toBeVisible();
    for (const week of [older, newer]) {
      const byWeek = currentEvidence.getByRole("listitem").filter({
        has: advisor.getByRole("link", { name: week, exact: true }),
      });
      await expect(byWeek.getByText(data.difficulty, { exact: true })).toBeVisible();
    }
    const archived = currentEvidence.getByRole("link", { name: older, exact: true });
    await expect(archived).toHaveCount(1);
    await expect(archived).toHaveAttribute("href", `${oldReport}?version=${data.olderVersion}`);
    await archived.click();
    await expect(advisor).toHaveURL(researchUrl(`${oldReport}?version=${data.olderVersion}`));
    await expect(advisor.getByText(data.privateSummary, { exact: true })).toBeVisible();
    await advisor.goBack();
    await expect(advisor).toHaveURL((url) => url.pathname === "/research"
      && url.searchParams.get("studentId") === data.studentId);
  });

  const progress = await test.step("同一份周报修订加入两条主课题结论", async () => {
    await student.getByRole("button", { name: "创建修订", exact: true }).click();
    for (const [index, conclusion] of data.conclusions.entries()) {
      await student.getByRole("button", { name: "添加进展", exact: true }).click();
      const label = index === 0 ? "关键进展" : `关键进展 ${index + 1}`;
      await student.getByRole("textbox", { name: label, exact: true }).fill(conclusion);
      await student.getByRole("combobox", { name: "进展归属课题", exact: true }).nth(index).click();
      await student.getByRole("option", { name: data.mainTitle, exact: true }).click();
    }
    const revising = waitForWrite(student, `${newReport}/revisions`);
    await student.getByRole("button", { name: "保存修订", exact: true }).click();
    const response = await revising;
    expect(response.status()).toBe(200);
    const report = await response.json();
    expect(report.progress).toEqual(data.conclusions.map((conclusion) =>
      expect.objectContaining({ conclusion, valid: true, weekStart: newer })));
    expect(await refreshActiveAlerts(advisor, data)).toEqual([]);
    await expect(noProgress).toHaveCount(0);
    return report.progress as { id: string; conclusion: string }[];
  });

  await test.step("逐条纠正，两条结论均无效后才恢复提醒", async () => {
    await reviewer.goto(researchUrl(newReport));
    await correct(reviewer, progress[0].conclusion, progress[0].id);
    expect(await refreshActiveAlerts(advisor, data)).toEqual([]);
    await expect(noProgress).toHaveCount(0);
    await expect(reviewer.getByText(progress[1].conclusion, { exact: true })).toBeVisible();
    await correct(reviewer, progress[1].conclusion, progress[1].id);
    expect(await refreshActiveAlerts(advisor, data)).toEqual([
      expect.objectContaining({ scope: "main", reason: "no_progress", weeks: [older, newer] }),
    ]);
    await expect(noProgress).toHaveCount(1);
    await expect(noProgress).toBeVisible();
  });

  await test.step("其他学生打开旧来源和工作台深链接时，仍按当前身份拒绝", async () => {
    const outsider = await researchPage("other");
    const historical = `${oldReport}?version=${data.olderVersion}`;
    const refusing = outsider.waitForResponse((response) => response.url() === researchUrl(`/api${historical}`));
    await outsider.goto(researchUrl(historical));
    expect((await refusing).status()).toBe(404);
    await expect(outsider.getByText(/记录不存在|无法读取|无权/).first()).toBeVisible();
    await expect(outsider.getByText(data.privateSummary, { exact: true })).toHaveCount(0);
    await expect(outsider.getByText(data.difficulty, { exact: true })).toHaveCount(0);
    await outsider.goto(researchUrl(`/research?studentId=${data.studentId}`));
    await expect(outsider.getByRole("alert")).toContainText("仅在组导师");
    const breadcrumb = outsider.getByRole("navigation", { name: "面包屑导航" });
    await expect(breadcrumb.getByText("科研工作台", { exact: true })).toBeVisible();
    const navigation = outsider.getByRole("navigation", { name: "主导航" });
    await expect(navigation.getByText("科研工作台", { exact: true })).toHaveCount(0);
    await expect(outsider.getByRole("table")).toHaveCount(0);
    await expect(outsider.locator(`[data-board-student="${data.studentId}"]`)).toHaveCount(0);
    await expect(outsider.getByRole("region", { name: "两周进展提醒", exact: true })).toHaveCount(0);
    await expect(outsider.getByText(data.privateSummary, { exact: true })).toHaveCount(0);
    const alertResponse = await outsider.request.get(researchUrl(`/api/research/alerts?studentId=${data.studentId}`));
    expect(alertResponse.status()).toBe(403);
    expect(await alertResponse.json()).toMatchObject({ code: "FORBIDDEN" });
  });
});

async function saveExemption(page: Page, dialog: Locator, expected: {
  studentId: string;
  topicId: string | null;
  date: string;
  reason: string;
}) {
  for (const label of ["开始日期", "结束日期"]) {
    const date = dialog.getByRole("combobox", { name: label, exact: true });
    await date.fill(expected.date);
    await date.press("Tab");
  }
  await dialog.getByRole("textbox", { name: "豁免原因", exact: true }).fill(expected.reason);
  const saving = waitForWrite(page, "/research/alerts/exemptions");
  const loading = waitForAlerts(page, expected.studentId);
  await dialog.getByRole("button", { name: "保存", exact: true }).click();
  const saved = await saving;
  expect(saved.status()).toBe(201);
  expect(await saved.json()).toMatchObject({
    studentId: expected.studentId, topicId: expected.topicId,
    from: expected.date, to: expected.date, reason: expected.reason,
  });
  await expect(dialog).toBeHidden();
  return readAlerts(loading);
}

test("导师登记有效期内的主课题豁免，个人提醒仍可核对", async ({ researchPage }) => {
  const { exemption, weeks } = researchData<AlertFixture>();
  const { studentId, topicId } = exemption;
  const [older, newer] = weeks;
  const advisor = await researchPage("advisor");
  const loading = waitForAlerts(advisor, studentId);
  const detail = await openStudent(advisor, exemption);
  const before = await readAlerts(loading);
  const personal = before.find((alert) => alert.scope === "student" && alert.state === "active");
  const main = before.find((alert) => alert.scope === "main" && alert.state === "active");
  for (const alert of [personal, main]) {
    expect(alert).toMatchObject({ reason: "no_progress", weeks: [older, newer] });
  }

  const alerts = detail.getByRole("region", { name: "两周进展提醒", exact: true });
  const noProgress = alerts.getByText("两周暂无关键进展", { exact: true });
  const register = detail.getByRole("button", { name: "登记豁免", exact: true });
  const dialog = advisor.getByRole("dialog", { name: "登记豁免", exact: true });
  await expect(noProgress).toHaveCount(2);
  await register.click();
  await dialog.getByRole("combobox", { name: "适用范围", exact: true }).click();
  await advisor.getByRole("option", { name: "主课题", exact: true }).click();
  const after = await saveExemption(advisor, dialog, {
    studentId, topicId, date: newer, reason: "R15 主课题仪器检修",
  });
  expect(after.filter((alert) => alert.state === "active")).toEqual([personal]);
  expect(after.find((alert) => alert.id === main?.id)).toMatchObject({
    topicId, state: "resolved", evidence: [
      expect.objectContaining({ weekStart: older, exempt: false }),
      expect.objectContaining({ weekStart: newer, exempt: true }),
    ],
  });
  await expect(noProgress).toHaveCount(1);
  const toggleEvidence = alerts.getByRole("button", { name: "两周证据", exact: true });
  await toggleEvidence.click();
  const evidence = alerts.getByRole("region", { name: "两周证据", exact: true });
  const currentEvidence = evidence.locator(":scope > article");
  await expect(currentEvidence).toHaveCount(1);
  await expect(currentEvidence.getByText("个人", { exact: true })).toBeVisible();
  await expect(currentEvidence.getByRole("link", { name: older, exact: true })).toBeVisible();
  await expect(currentEvidence.getByRole("link", { name: newer, exact: true })).toBeVisible();
  const history = evidence.locator("details");
  await history.getByText("提醒历史", { exact: true }).click();
  const resolvedMain = history.getByRole("article").filter({
    has: advisor.getByRole("link", { name: "主课题", exact: true }),
  }).filter({ has: advisor.getByText("两周暂无关键进展", { exact: true }) });
  await expect(resolvedMain.getByText("已解除", { exact: true })).toBeVisible();
  const exemptWeek = resolvedMain.getByRole("listitem").filter({
    has: advisor.getByText("已豁免", { exact: true }),
  });
  await expect(exemptWeek.getByRole("link", { name: newer, exact: true })).toBeVisible();
  await toggleEvidence.click();

  await register.click();
  const afterPersonal = await saveExemption(advisor, dialog, {
    studentId, topicId: null, date: newer, reason: "R15 学生已获准请假",
  });
  expect(afterPersonal.filter((alert) => alert.state === "active")).toEqual([]);
  expect(afterPersonal.find((alert) => alert.id === personal?.id)).toMatchObject({ state: "resolved" });
  await expect(noProgress).toHaveCount(0);
  await register.click();
  await expect(dialog).toBeVisible();
});
