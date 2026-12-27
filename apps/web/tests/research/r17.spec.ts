import { expect, type Locator, type Page } from "@playwright/test";
import { researchData, researchUrl, test } from "./fixtures";

type InboxFixture = {
  studentId: string;
  otherId: string;
  unopenedId: string;
  browserId: string;
  browserName: string;
  taskId: string;
  taskTitle: string;
  deadlineTaskId: string;
  oldNotificationId: string;
  newNotificationId: string;
  handoffAlertId: string;
  handoffNote: string;
  workDate: string;
  today: string;
  browserAlertId: string;
  alertNextId: string;
  alertNextName: string;
  nextAlertId: string;
  latestConclusion: string;
  latestDueWeek: string;
  singleMatchTaskId: string;
  singleMatchTitle: string;
  nextMatchTitle: string;
  digestId: string;
  missingName: string;
  excludedNames: string[];
  transferId: string;
  boundaryId: string;
  boundaryName: string;
};

type Notice = { id: string; source: { kind: string } | null };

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

async function notificationAction(page: Page, id: string, kind: string, label: string) {
  const loading = requestTo(page, "GET", "notifications");
  await page.goto(researchUrl("/notifications"));
  const { items }: { items: Notice[] } = await (await loading).json();
  const visibleSources = items.filter((item) => item.source?.kind === kind);
  const index = visibleSources.findIndex((item) => item.id === id);
  expect(index).toBeGreaterThanOrEqual(0);
  return page.getByRole("button", { name: label, exact: true }).nth(index);
}

test("快捷筛选后在窄屏验收任务，返回仍保留页码、学生行和待审改期", async ({ researchPage }) => {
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
  const first = studentRow(page, data.studentId);
  await expect(first).toBeVisible();
  await first.getByRole("button", { name: "展开 学生甲", exact: true }).click();
  await page.getByRole("button", { name: "下一位", exact: true }).click();
  await expect(page).toHaveURL((url) => url.searchParams.get("offset") === "1"
    && url.searchParams.get("studentId") === data.otherId && url.searchParams.get("todo") === "all");
  await expect(studentRow(page, data.otherId).getByRole("button", { name: "收起 学生乙", exact: true })).toBeVisible();
  const paging = page.getByRole("navigation", { name: "分页" });
  await paging.getByRole("button", { name: "下一页" }).click();
  await expect(page).toHaveURL((url) => url.searchParams.get("offset") === "2");
  const row = studentRow(page, data.browserId);
  await expect(row).toBeVisible();
  await page.setViewportSize({ width: 390, height: 750 });
  const detail = await expand(page, row, data);
  const task = detail.getByRole("link", { name: data.taskTitle, exact: true }).first();
  const deadline = detail.locator(`a[href="/tasks/${data.deadlineTaskId}"]`);
  await expect(deadline).toBeVisible();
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
  await expect(deadline).toBeVisible();
});

test("第二页的待审转入打开具体申请并保留返回位置", async ({ researchPage }) => {
  const data = researchData<InboxFixture>();
  const page = await researchPage("peer");
  await page.goto(researchUrl("/research?limit=1&offset=1&todo=task_topic_request&name=R17"));
  const row = studentRow(page, data.boundaryId);
  await row.getByRole("button", { name: `展开 ${data.boundaryName}`, exact: true }).click();
  const details = page.locator(`#research-student-${data.boundaryId}-details`);
  const href = `/tasks?transferRequestId=${data.transferId}`;
  await expect(details.getByRole("link", { name: "R17 双学生协作课题" })).toHaveAttribute("href", href);
  await details.getByRole("link", { name: "R17 双学生协作课题" }).click();
  await expect(page).toHaveURL(researchUrl(href));
  await expect.poll(() => page.evaluate(() => window.history.state?.taskTransferFromBoard)).toBe(data.transferId);
  await page.goBack();
  await expect(page).toHaveURL((url) => url.pathname === "/research"
    && url.searchParams.get("name") === "R17" && url.searchParams.get("todo") === "task_topic_request"
    && url.searchParams.get("offset") === "1" && url.searchParams.get("position") === data.boundaryId
    && url.searchParams.get("positionIndex") === "1");
  await expect(details.getByRole("link", { name: "R17 双学生协作课题" })).toBeVisible();
});

test("外部任务页处理唯一命中项，返回筛选后展开下一名学生", async ({ researchPage }) => {
  const data = researchData<InboxFixture>();
  const page = await researchPage("peer");
  await page.goto(researchUrl("/research?limit=1"));
  await page.getByRole("textbox", { name: "按姓名筛选" }).fill("学生");
  await page.getByRole("button", { name: "我的待办", exact: true }).click();
  await page.getByRole("combobox", { name: "待办类型", exact: true }).click();
  await page.getByRole("option", { name: "待验收", exact: true }).click();
  const original = studentRow(page, data.studentId);
  await original.getByRole("button", { name: "展开 学生甲", exact: true }).click();
  const detail = page.locator(`#research-student-${data.studentId}-details`);
  await detail.getByRole("link", { name: data.singleMatchTitle, exact: true }).click();
  await expect(page).toHaveURL(researchUrl(`/tasks/${data.singleMatchTaskId}`));
  await completeTask(page, data.singleMatchTaskId);
  await page.goBack();
  await expect(page).toHaveURL((url) => url.pathname === "/research"
    && url.searchParams.get("name") === "学生" && url.searchParams.get("todo") === "pending_review"
    && url.searchParams.get("studentId") === data.otherId);
  const next = studentRow(page, data.otherId);
  await expect(next).toBeInViewport();
  await expect(next.getByRole("button", { name: "收起 学生乙", exact: true })).toBeVisible();
  await expect(page.locator(`#research-student-${data.otherId}-details`)
    .getByRole("link", { name: data.nextMatchTitle, exact: true })).toBeVisible();
  await expect(original).toHaveCount(0);
});

test("到期复查重新出现，已读保留提醒并展开周报与最近结论", async ({ researchPage }) => {
  const data = researchData<InboxFixture>();
  const page = await researchPage("peer");
  await openBoard(page);
  await page.getByRole("textbox", { name: "按姓名筛选" }).fill("R17 浏览");
  await page.getByRole("button", { name: "需要关注", exact: true }).click();
  await expect(page).toHaveURL((url) => url.searchParams.get("attention") === "all"
    && url.searchParams.get("name") === "R17 浏览");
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

  const staleNote = "R17 此表单因并发修改需要重新确认";
  const otherNote = "R17 另一会话已记录复查";
  const confirmedNote = "R17 已读新记录后再次确认";
  const rv = await page.request.get(researchUrl(`/api/research/alerts/${data.browserAlertId}/follow-up`));
  const original: { version: number; history: { note: string; action: string }[] } = await rv.json();
  await alert.getByRole("button", { name: "复查", exact: true }).click();
  const review = page.getByRole("dialog", { name: "复查提醒", exact: true });
  await review.getByRole("textbox", { name: "跟进备注", exact: true }).fill(staleNote);
  const concurrent = await researchPage("peer");
  const api = researchUrl(`/api/research/alerts/${data.browserAlertId}/follow-up`);
  const intervening = await concurrent.request.post(api, {
    headers: { Origin: new URL(api).origin }, data: { version: original.version, action: "review", note: otherNote },
  });
  expect(intervening.status()).toBe(200);
  const conflict = requestTo(page, "POST", `research/alerts/${data.browserAlertId}/follow-up`);
  await review.getByRole("button", { name: "保存", exact: true }).click();
  expect((await conflict).status()).toBe(409);
  await expect(review).toBeHidden();
  const unsaved = page.getByRole("alert").filter({ hasText: "本次跟进未保存" });
  await expect(unsaved).toBeVisible();
  await expect(alert.getByText(otherNote, { exact: true })).toBeVisible();
  await expect(alert.getByText(staleNote, { exact: true })).toHaveCount(0);
  const refreshed = await (await page.request.get(api)).json();
  expect(refreshed.version).toBe(original.version + 1);
  expect(refreshed.history).toHaveLength(original.history.length + 1);
  await alert.getByRole("button", { name: "复查", exact: true }).click();
  await review.getByRole("textbox", { name: "跟进备注", exact: true }).fill(confirmedNote);
  const confirmed = requestTo(page, "POST", `research/alerts/${data.browserAlertId}/follow-up`);
  await review.getByRole("button", { name: "保存", exact: true }).click();
  const saved = await confirmed;
  expect(saved.status()).toBe(200);
  const reviewed = await saved.json();
  expect(reviewed.version).toBe(original.version + 2);
  expect(reviewed.history.at(-1)).toMatchObject({ action: "review", note: confirmedNote });
  await expect(review).toBeHidden();
  await expect(unsaved).toHaveCount(0);

  await alert.getByRole("button", { name: "解决", exact: true }).click();
  const resolving = page.getByRole("dialog", { name: "解决提醒", exact: true });
  const resolve = requestTo(page, "POST", `research/alerts/${data.browserAlertId}/follow-up`);
  await resolving.getByRole("button", { name: "保存", exact: true }).click();
  expect((await resolve).status()).toBe(200);
  await expect(page).toHaveURL((url) => url.pathname === "/research" && url.searchParams.get("attention") === "all"
    && url.searchParams.get("name") === "R17 浏览" && url.searchParams.get("studentId") === data.alertNextId);
  await expect(studentRow(page, data.alertNextId).getByRole("button", { name: `收起 ${data.alertNextName}`, exact: true })).toBeVisible();
  await expect(row).toHaveCount(0);

  const nextDetail = page.locator(`#research-student-${data.alertNextId}-details`);
  await nextDetail.getByRole("button", { name: "复查", exact: true }).click();
  await review.getByRole("textbox", { name: "跟进备注", exact: true }).fill(staleNote);
  const nextApi = researchUrl(`/api/research/alerts/${data.nextAlertId}/follow-up`);
  const nextOriginal = await (await concurrent.request.get(nextApi)).json();
  const winning = await concurrent.request.post(nextApi, {
    headers: { Origin: new URL(nextApi).origin },
    data: { version: nextOriginal.version, action: "resolve", note: otherNote },
  });
  expect(winning.status()).toBe(200);
  const losing = requestTo(page, "POST", `research/alerts/${data.nextAlertId}/follow-up`);
  await review.getByRole("button", { name: "保存", exact: true }).click();
  expect((await losing).status()).toBe(409);
  await expect(review).toBeHidden();
  await expect(studentRow(page, data.alertNextId)).toHaveCount(0);
  await expect(unsaved).toBeVisible();
  const committed = await (await concurrent.request.get(nextApi)).json();
  expect(committed).toMatchObject({ state: "resolved", version: nextOriginal.version + 1 });
  expect(committed.history).toHaveLength(nextOriginal.history.length + 1);
  expect(committed.history.at(-1)).toMatchObject({ action: "resolve", note: otherNote });
  await unsaved.getByRole("button", { name: "查看最新跟进", exact: true }).click();
  await expect(page).toHaveURL((url) => url.pathname === "/research" && url.searchParams.get("alertId") === data.nextAlertId);
  const closed = page.getByRole("region", { name: "提醒跟进", exact: true });
  await expect(closed.getByText("已解决", { exact: true })).toBeVisible();
  await closed.getByText("跟进记录", { exact: true }).click();
  await expect(closed.getByText(otherNote, { exact: true })).toBeVisible();
});

test("更换导师后旧提醒来源失权，新导师可重试打开跟进记录", async ({ researchPage }) => {
  const data = researchData<InboxFixture>();
  const oldMentor = await researchPage("advisor");
  const denied = await oldMentor.request.get(researchUrl(`/api/notifications/${data.oldNotificationId}/source`));
  expect(denied.status()).toBe(404);
  expect(await denied.json()).toMatchObject({ code: "NOT_FOUND" });
  expect(await denied.text()).not.toContain(data.handoffNote);
  await oldMentor.goto(researchUrl(`/notifications?source=${data.oldNotificationId}`));
  await expect(oldMentor.getByRole("alert")).toContainText("记录不存在");
  await expect(oldMentor.getByText(data.handoffNote, { exact: true })).toHaveCount(0);

  const newMentor = await researchPage("peer");
  const currentSource = await notificationAction(newMentor, data.newNotificationId, "research_alert", "查看提醒");
  const path = researchUrl(`/api/notifications/${data.newNotificationId}/source`);
  await newMentor.route(path, (route) => route.abort("failed"), { times: 1 });
  await currentSource.click();
  await expect(newMentor.getByRole("alert")).toContainText("无法打开通知来源");
  await expect(newMentor).toHaveURL((url) => url.pathname === "/notifications");
  const recheck = requestTo(newMentor, "GET", `notifications/${data.newNotificationId}/source`);
  await currentSource.click();
  expect((await recheck).status()).toBe(200);
  await expect(newMentor).toHaveURL((url) => url.pathname === "/research" && url.searchParams.get("alertId") === data.handoffAlertId);
  const followup = newMentor.getByRole("region", { name: "提醒跟进", exact: true });
  await expect(followup.getByText("已解决", { exact: true })).toBeVisible();
  await followup.getByText("跟进记录", { exact: true }).click();
  await expect(followup.getByText(data.handoffNote, { exact: true })).toBeVisible();
});

test("缺报通知打开选定周的当前导师催报名册", async ({ researchPage }) => {
  const data = researchData<InboxFixture>();
  const page = await researchPage("advisor");
  const digest = await notificationAction(page, data.digestId, "weekly_report_missing", "查看缺报汇总");
  await digest.click();
  await expect(page).toHaveURL((url) => url.pathname === "/reports"
    && url.searchParams.get("weekStart") === data.latestDueWeek && url.searchParams.get("review") === "missing");
  await expect(page.getByText("待催报", { exact: true })).toBeVisible();
  await expect(page.getByText(data.missingName, { exact: true })).toBeVisible();
  for (const name of data.excludedNames) {
    await expect(page.getByText(name, { exact: true })).toHaveCount(0);
  }
});
