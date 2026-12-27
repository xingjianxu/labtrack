import { expect, type Page } from "@playwright/test";
import { researchData, researchUrl, test } from "./fixtures";

test.use({ actionTimeout: 10_000 });

type HistoryFixture = {
  studentId: string;
  studentName: string;
  successorId: string;
  successorName: string;
  taskId: string;
  taskTitle: string;
  taskLog: string;
  logId: string;
  eventId: string;
  journalDay: string;
  journalBody: string;
  meetingDate: string;
  meetingTitle: string;
  presentationId: string;
};

const navigation = (page: Page) => page.getByRole("navigation", { name: "主导航" });
const history = (page: Page) => page.getByRole("region", { name: "科研档案", exact: true });
const profilePath = (data: HistoryFixture) => `/people/${data.studentId}`;
const historyApi = (data: HistoryFixture) => `/api${profilePath(data)}/research`;
const logPath = (data: HistoryFixture) => `/tasks/${data.taskId}#log-${data.logId}`;
const historyLink = (page: Page, href: string) => history(page).locator(`a[href="${href}"]`);
const journalPath = (data: HistoryFixture) => `/journals?studentId=${data.studentId}&date=${data.journalDay}`;

async function viewFilteredStudent(advisor: Page, data: HistoryFixture) {
  await advisor.goto(researchUrl("/"));
  await navigation(advisor).getByText("科研工作台", { exact: true }).click();
  await expect(advisor).toHaveURL((url) => url.pathname === "/research");
  await advisor.goto(researchUrl("/research?limit=1"));
  const name = advisor.getByRole("textbox", { name: "按姓名筛选" });
  await name.fill(data.studentName);
  await expect(advisor).toHaveURL((url) => url.searchParams.get("name") === data.studentName);
  const table = advisor.getByRole("table");
  await advisor.getByRole("navigation", { name: "分页" }).getByRole("button", { name: "下一页" }).click();
  const profileLink = table.locator(`a[href="${profilePath(data)}"]`);
  await expect(profileLink).toBeVisible();
  const row = table.getByRole("row").filter({ has: advisor.locator(`a[href="${profilePath(data)}"]`) });
  await row.getByRole("button", { name: `展开 ${data.studentName}` }).click();
  await profileLink.click();
  await expect(advisor).toHaveURL(researchUrl(profilePath(data)));
  await expect(history(advisor)).toBeVisible();

  await advisor.goBack();
  await expect(advisor).toHaveURL((url) => url.pathname === "/research"
    && url.searchParams.get("name") === data.studentName && url.searchParams.get("limit") === "1"
    && url.searchParams.get("offset") === "1" && url.searchParams.get("studentId") === data.studentId
    && url.searchParams.get("position") === data.studentId);
  await expect(name).toHaveValue(data.studentName);
  await expect(profileLink).toBeInViewport();
  await expect(row.getByRole("button", { name: `收起 ${data.studentName}` })).toBeVisible();
  await profileLink.click();
}

async function filterJournalDay(page: Page, data: HistoryFixture) {
  const section = history(page);
  for (const label of ["开始日期", "结束日期"]) {
    const input = section.getByRole("combobox", { name: label });
    await input.fill(data.journalDay);
    await input.press("Tab");
  }
  const filtered = page.waitForResponse((response) => {
    const url = new URL(response.url());
    return url.pathname === historyApi(data) && url.searchParams.get("from") === data.journalDay
      && url.searchParams.get("to") === data.journalDay;
  });
  await section.getByRole("button", { name: "筛选", exact: true }).click();
  expect((await filtered).status()).toBe(200);
  await expect(section.getByRole("link")).toHaveCount(1);
  await expect(historyLink(page, journalPath(data))).toBeVisible();
  await expect(section.getByText(data.journalBody, { exact: true })).toHaveCount(0);
}

async function reassignTask(advisor: Page, data: HistoryFixture) {
  await advisor.getByRole("button", { name: "转派任务", exact: true }).click();
  const dialog = advisor.getByRole("dialog", { name: "转派任务", exact: true });
  await dialog.getByRole("combobox").click();
  await advisor.getByRole("option", { name: data.successorName, exact: true }).click();
  const reassigned = advisor.waitForResponse((response) => response.request().method() === "POST"
    && new URL(response.url()).pathname === `/api/tasks/${data.taskId}/reassign`);
  await dialog.getByRole("button", { name: "转派任务", exact: true }).click();
  const response = await reassigned;
  expect(response.status()).toBe(200);
  expect(await response.json()).toMatchObject({ task: { assignee: { id: data.successorId } } });
  await expect(dialog).toBeHidden();
}

test("导师从工作台按日期回顾来源并返回原学生，转派后原执行人的档案隐藏旧任务", async ({ researchPage }) => {
  test.setTimeout(70_000);
  const data = researchData<HistoryFixture>();
  const advisor = await researchPage("advisor");
  await viewFilteredStudent(advisor, data);
  const section = history(advisor);
  await expect(section.getByText(data.meetingDate, { exact: true })).toBeVisible();
  await expect(advisor.getByText("工作动态", { exact: true })).toBeVisible();
  await expect(advisor.getByRole("button", { name: "学术成果主页", exact: true })).toBeVisible();

  await filterJournalDay(advisor, data);
  await section.getByRole("button", { name: "重置", exact: true }).click();
  await expect(historyLink(advisor, logPath(data))).toBeVisible();
  const documents: string[] = [];
  advisor.on("request", (request) => {
    if (request.resourceType() === "document") documents.push(request.url());
  });
  await historyLink(advisor, journalPath(data)).click();
  await expect(advisor).toHaveURL(researchUrl(journalPath(data)));
  await expect(advisor.getByRole("textbox", { name: "实验日志正文", exact: true })
    .getByText(data.journalBody, { exact: true })).toBeVisible();
  await advisor.goBack();
  const meeting = historyLink(advisor, `/presentations/${data.presentationId}`);
  await expect(meeting).toContainText(data.meetingTitle);
  await meeting.click();
  await expect(advisor).toHaveURL(researchUrl(`/presentations/${data.presentationId}`));
  await expect(advisor.getByRole("textbox", { name: "汇报正文", exact: true })
    .getByText("组会中已保存的工作汇报", { exact: true })).toBeVisible();
  await advisor.goBack();
  const eventPath = `/tasks/${data.taskId}#event-${data.eventId}`;
  await historyLink(advisor, eventPath).click();
  await expect(advisor).toHaveURL(researchUrl(eventPath));
  await expect(advisor.locator(`#event-${data.eventId}`)).toBeInViewport();
  await advisor.goBack();
  expect(documents).toEqual([]);

  const student = await researchPage("student");
  await student.goto(researchUrl("/profile"));
  await expect(historyLink(student, logPath(data))).toBeVisible();
  await historyLink(student, logPath(data)).click();
  const oldUrl = researchUrl(logPath(data));
  await expect(student).toHaveURL(oldUrl);
  const originalLog = student.locator(`#log-${data.logId}`);
  await expect(originalLog.getByText(data.taskLog, { exact: true })).toBeVisible();

  await historyLink(advisor, logPath(data)).click();
  await expect(advisor).toHaveURL(oldUrl);
  await expect(advisor.locator(`#log-${data.logId}`)).toBeInViewport();
  await reassignTask(advisor, data);
  await advisor.goBack();
  await expect(historyLink(advisor, logPath(data))).toBeVisible();

  await student.goBack();
  await expect(student).toHaveURL(researchUrl("/profile"));
  await expect(historyLink(student, journalPath(data))).toBeVisible();
  await expect(history(student)).not.toContainText(data.taskTitle);
  const denied = student.waitForResponse((response) => new URL(response.url()).pathname === `/api/tasks/${data.taskId}`);
  await student.goto(oldUrl);
  expect((await denied).status()).toBe(404);
  await expect(student.getByRole("alert")).toBeVisible();
  await expect(student.getByText(data.taskLog, { exact: true })).toHaveCount(0);

  const successor = await researchPage("other");
  await successor.goto(oldUrl);
  await expect(successor.locator(`#log-${data.logId}`).getByText(data.taskLog, { exact: true })).toBeVisible();
  await successor.goto(researchUrl("/profile"));
  await expect(history(successor).getByText(data.taskTitle, { exact: true })).toBeVisible();
  await expect(historyLink(successor, logPath(data))).toHaveCount(0);
});

async function expectPublicProfile(page: Page, data: HistoryFixture) {
  await expect(page.getByRole("heading", { name: data.studentName, exact: true })).toBeVisible();
  await expect(page.getByText("工作动态", { exact: true })).toBeVisible();
  await expect(history(page)).toHaveCount(0);
  await expect(page.getByText(data.journalBody, { exact: true })).toHaveCount(0);
  const response = await page.request.get(researchUrl(historyApi(data)));
  expect(response.status()).toBe(403);
  expect(await response.json()).toMatchObject({ code: "FORBIDDEN" });
}

test("其他学生、纯管理员和切换为学生的导师仍可看公开资料，私密档案请求被拒绝", async ({ researchPage }) => {
  const data = researchData<HistoryFixture>();
  for (const role of ["other", "admin"]) {
    const page = await researchPage(role);
    await page.goto(researchUrl(profilePath(data)));
    await expectPublicProfile(page, data);
  }

  const peer = await researchPage("peer");
  await peer.goto(researchUrl(profilePath(data)));
  await expect(historyLink(peer, journalPath(data))).toBeVisible();
  await navigation(peer).getByText("用户管理", { exact: true }).click();
  const successor = peer.getByRole("row").filter({ has: peer.locator(`a[href="/people/${data.successorId}"]`) });
  await successor.getByRole("button", { name: "账号管理" }).hover();
  await peer.getByRole("menuitem", { name: "切换至此身份" }).click();
  await expect(peer.getByRole("button", { name: "退出切换" })).toBeVisible();
  await peer.goto(researchUrl(profilePath(data)));
  await expectPublicProfile(peer, data);
});
