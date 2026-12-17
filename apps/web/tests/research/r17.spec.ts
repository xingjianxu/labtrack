import { expect, type Locator, type Page } from "@playwright/test";
import { researchData, researchUrl, test } from "./fixtures";

type InboxFixture = {
  studentId: string;
  unopenedId: string;
  browserId: string;
  browserName: string;
  taskId: string;
  taskTitle: string;
  helpId: string;
  oldNotificationId: string;
  oldHelpId: string;
  oldQuestion: string;
  fallbackId: string;
  workDate: string;
  today: string;
  browserAlertId: string;
  latestConclusion: string;
  latestDueWeek: string;
  reportVersion: number;
  feedbackNotificationId: string;
};

function studentRow(page: Page, id: string) {
  return page.getByRole("row").filter({ has: page.locator(`a[href="/people/${id}"]`) });
}

async function expand(page: Page, row: Locator, data: InboxFixture) {
  const expand = row.getByRole("button", { name: `展开 ${data.browserName}`, exact: true });
  await expand.click();
  const detail = page.locator(`#research-student-${data.browserId}-details`);
  await expect(detail).toBeVisible();
  return detail;
}

function requestTo(page: Page, method: string, path: string) {
  return page.waitForResponse((response) => response.request().method() === method
    && new URL(response.url()).pathname === `/api/${path}`);
}

async function openBoard(page: Page) {
  await page.goto(researchUrl("/students"));
  await page.getByRole("navigation", { name: "主导航" }).getByText("科研工作台", { exact: true }).click();
  await expect(page).toHaveURL((url) => url.pathname === "/research");
}

async function completeTask(page: Page, taskId: string) {
  await page.getByRole("button", { name: "更改状态", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "更改状态", exact: true });
  await dialog.getByRole("combobox", { name: "状态" }).click();
  await page.getByRole("option", { name: "已完成", exact: true }).click();
  const decision = requestTo(page, "POST", `tasks/${taskId}/status`);
  await dialog.getByRole("button", { name: "保存状态", exact: true }).click();
  const saved = await decision;
  expect(saved.status()).toBe(200);
  expect(await saved.json()).toMatchObject({ task: { id: taskId, status: "completed" } });
  await expect(dialog).toBeHidden();
}

test("快捷筛选后在窄屏验收任务，返回仍保留页码、学生行和未处理求助", async ({ researchPage }) => {
  const data = researchData<InboxFixture>();
  const page = await researchPage("peer");
  await openBoard(page);
  await expect(studentRow(page, data.unopenedId)).toBeVisible();
  await expect(page.getByRole("columnheader", { name: /评分|分数|排名/ })).toHaveCount(0);
  await page.goto(researchUrl("/research?limit=1"));
  await page.getByRole("textbox", { name: "按姓名筛选" }).fill("学生");
  await page.getByRole("button", { name: "我的待办", exact: true }).click();
  await expect(page).toHaveURL((url) => url.searchParams.get("todo") === "all"
    && url.searchParams.get("name") === "学生");
  await expect(studentRow(page, data.studentId)).toBeVisible();
  const paging = page.getByRole("navigation", { name: "分页" });
  for (const offset of ["1", "2"]) {
    await paging.getByRole("button", { name: "下一页" }).click();
    await expect(page).toHaveURL((url) => url.searchParams.get("offset") === offset);
  }
  const row = studentRow(page, data.browserId);
  await expect(row).toBeVisible();
  await page.setViewportSize({ width: 390, height: 750 });
  const detail = await expand(page, row, data);
  const task = detail.getByRole("link", { name: data.taskTitle, exact: true }).first();
  const help = detail.locator(`a[href="/guidance?id=${data.helpId}"]`);
  await expect(help).toBeVisible();
  await task.scrollIntoViewIfNeeded();
  await expect(task).toBeInViewport();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
  await task.click();
  await expect(page).toHaveURL(researchUrl(`/tasks/${data.taskId}`));
  await completeTask(page, data.taskId);

  await page.goBack();
  await expect(page).toHaveURL((url) => url.pathname === "/research" && url.searchParams.get("name") === "学生"
    && url.searchParams.get("todo") === "all" && url.searchParams.get("offset") === "2"
    && url.searchParams.get("studentId") === data.browserId);
  await expect(row).toBeInViewport();
  await expect(task).toHaveCount(0);
  await expect(help).toBeVisible();
});

test("到期复查重新出现，已读保留提醒并展开周报与最近结论", async ({ researchPage }) => {
  const data = researchData<InboxFixture>();
  const page = await researchPage("peer");
  await openBoard(page);
  await page.getByRole("textbox", { name: "按姓名筛选" }).fill(data.browserName);
  await page.getByRole("button", { name: "需要关注", exact: true }).click();
  await expect(page).toHaveURL((url) => url.searchParams.get("attention") === "all"
    && url.searchParams.get("name") === data.browserName);
  const row = studentRow(page, data.browserId);
  const detail = await expand(page, row, data);
  await expect(detail.getByText(data.latestConclusion, { exact: true }).first()).toBeVisible();
  await expect(detail.locator(`a[href="/reports/${data.browserId}/${data.latestDueWeek}"]`).first()).toBeVisible();
  await expect(detail.locator("a[href^='/presentations/']", { hasText: data.workDate })).toBeVisible();

  const alert = detail.getByRole("article").filter({ hasText: "两周暂无关键进展" });
  await expect(alert).toContainText(data.today);
  const mark = alert.getByRole("button", { name: "标为已读", exact: true });
  const receipt = requestTo(page, "PUT", `research/alerts/${data.browserAlertId}/read`);
  await mark.click();
  const response = await receipt;
  expect(response.status()).toBe(200);
  expect(await response.json()).toMatchObject({ id: data.browserAlertId, readAt: expect.any(String) });
  await expect(alert).toBeVisible();
  await expect(alert.getByRole("button", { name: "复查", exact: true })).toBeVisible();

  const student = await researchPage("other");
  const oldBoard = page.url();
  await student.goto(oldBoard);
  await expect(student.getByRole("alert")).toContainText("仅在组导师");
  await expect(student.getByText(data.latestConclusion, { exact: true })).toHaveCount(0);
  const write = await student.request.post(researchUrl(`/api/research/alerts/${data.browserAlertId}/follow-up`), {
    headers: { Origin: new URL(oldBoard).origin }, data: { version: 2, action: "resolve" },
  });
  expect(write.status()).toBe(403);
  expect(await write.json()).toMatchObject({ code: "FORBIDDEN" });
  expect(await write.text()).not.toContain(data.latestConclusion);
});

test("通知重新鉴权，换导师后的旧来源拒绝，新导师打开仍在处理的求助", async ({ researchPage }) => {
  const data = researchData<InboxFixture>();
  const oldMentor = await researchPage("advisor");
  await oldMentor.goto(researchUrl("/notifications"));
  const oldGuidance = oldMentor.getByRole("listitem").filter({ hasText: "收到一条私密指导消息" });
  await expect(oldGuidance.first()).toBeVisible();
  await expect(oldGuidance.getByRole("button", { name: "查看指导", exact: true })).toHaveCount(0);
  await expect(oldMentor.getByText(data.oldQuestion, { exact: true })).toHaveCount(0);
  const denied = await oldMentor.request.get(researchUrl(`/api/notifications/${data.oldNotificationId}/source`));
  expect(denied.status()).toBe(404);
  expect(await denied.json()).toMatchObject({ code: "NOT_FOUND" });
  expect(await denied.text()).not.toContain(data.oldQuestion);

  const newMentor = await researchPage("peer");
  await openBoard(newMentor);
  await newMentor.getByRole("button", { name: "我的待办", exact: true }).click();
  const student = studentRow(newMentor, data.studentId);
  await student.getByRole("button", { name: "展开 学生甲", exact: true }).click();
  await newMentor.locator(`a[href="/guidance?id=${data.oldHelpId}"]`).click();
  await expect(newMentor).toHaveURL((url) => url.pathname === "/guidance" && url.searchParams.get("id") === data.oldHelpId);
  await expect(newMentor.getByText(data.oldQuestion, { exact: true }).first()).toBeVisible();
});
