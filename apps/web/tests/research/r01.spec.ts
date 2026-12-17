import { expect, type Page, type Locator } from "@playwright/test";
import { researchData, researchUrl, test } from "./fixtures";

type BoardFixture = {
  name: string;
  advisorName: string;
  advisorId: string;
  direction: string;
  directionId: string;
  studentId: string;
  unopenedId: string;
  unassignedId: string;
  year: number;
  taskId: string;
  taskTitle: string;
  otherTaskTitle: string;
  thesisTitle: string;
  journalDate: string;
  workDate: string;
  presentationId: string;
  otherStudentId: string;
  completedTaskId: string;
  completedTaskTitle: string;
};

const nav = (page: Page) => page.getByRole("navigation", { name: "主导航" });
const boardEntry = (page: Page) => nav(page).getByText("科研工作台", { exact: true });
const board = (page: Page) => page.getByRole("table");
const personLink = (page: Page, id: string) => page.locator(`a[href="/people/${id}"]`);
const personRow = (table: Locator, page: Page, id: string) =>
  table.getByRole("row").filter({ has: personLink(page, id) });

async function openBoard(page: Page) {
  await page.goto(researchUrl("/"));
  await expect(page).toHaveURL(researchUrl("/students"));
  await boardEntry(page).click();
  await expect(page).toHaveURL((url) => url.pathname === "/research");
  await expect(board(page)).toBeVisible();
}

async function selectFilter(page: Page, name: string, option: string) {
  await page.getByRole("combobox", { name, exact: true }).click();
  await page.getByRole("option", { name: option, exact: true }).click();
}

test("导师在同名学生中展开科研记录，打开档案和任务后保留第二页，在窄屏继续查看", async ({ researchPage }) => {
  const data = researchData<BoardFixture>();
  const page = await researchPage("advisor");
  await openBoard(page);
  await expect(board(page).getByRole("link", { name: data.name, exact: true })).toHaveCount(2);
  await expect(board(page).getByRole("link", { name: "科研未分配学生", exact: true })).toBeVisible();
  const other = personRow(board(page), page, data.otherStudentId);
  await expect(other).toContainText("改期待审");
  await other.getByRole("button", { name: "展开 科研其他学生" }).click();
  await expect(page.getByText("已结任务的待审改期", { exact: true })).toBeVisible();
  await expect(page.getByRole("link", { name: data.completedTaskTitle, exact: true }))
    .toHaveAttribute("href", `/tasks/${data.completedTaskId}`);

  await page.goto(researchUrl("/research?limit=1"));
  const name = page.getByRole("textbox", { name: "按姓名筛选" });
  await name.fill(data.name);
  await selectFilter(page, "导师", data.advisorName);
  await selectFilter(page, "研究方向", data.direction);
  await selectFilter(page, "入学年份", String(data.year));
  await page.getByRole("checkbox", { name: "我指导的学生", exact: true }).click();

  const pagination = page.getByRole("navigation", { name: "分页" });
  const unopened = personRow(board(page), page, data.unopenedId);
  const active = personRow(board(page), page, data.studentId);
  await expect(unopened).toBeVisible();
  await expect(active).toHaveCount(0);
  await expect(unopened).toContainText("尚未设置");
  await expect(unopened).toContainText("尚无工作汇报");
  const unopenedLink = unopened.getByRole("link", { name: data.name, exact: true });
  await unopenedLink.hover();
  const profile = page.getByRole("group", { name: `${data.name}的资料`, exact: true });
  await expect(profile.getByText("本科", { exact: true })).toBeVisible();
  await name.hover();
  await expect(profile).toBeHidden();
  const expand = unopened.getByRole("button", { name: `展开 ${data.name}` });
  await expand.focus();
  await page.keyboard.press("Tab");
  await expect(unopenedLink).toBeFocused();
  await expect(profile).toBeVisible();
  await page.keyboard.press("Escape");
  await expand.click();
  const emptyDetailId = await unopened.getByRole("button", { name: `收起 ${data.name}` }).getAttribute("aria-controls");
  expect(emptyDetailId).toBeTruthy();
  await expect(page.locator(`[id="${emptyDetailId}"]`).getByText("暂无需推进的任务", { exact: true })).toBeVisible();

  await pagination.getByRole("button", { name: "下一页" }).click();
  await expect(active).toBeVisible();
  await expect(unopened).toHaveCount(0);
  await expect(active).toContainText(data.thesisTitle);
  await expect(active).toContainText(data.journalDate);
  await expect(active).toContainText(data.workDate);
  await expect(active).toContainText("待验收");
  await expect(active).toContainText("改期待审");
  await expect(active).toContainText("超期");

  await active.getByRole("button", { name: `展开 ${data.name}` }).click();
  const taskLink = page.getByRole("region", { name: "未结任务", exact: true })
    .getByRole("link", { name: data.taskTitle, exact: true });
  await expect(page.getByRole("link", { name: data.otherTaskTitle, exact: true })).toBeVisible();
  await expect(taskLink).toHaveAttribute("href", `/tasks/${data.taskId}`);
  const journalLink = page.locator('a[href^="/journals?"]');
  await expect(journalLink).toHaveCount(1);
  const workLink = page.locator(`a[href^="/presentations/${data.presentationId}"]`);
  await expect(workLink).toHaveCount(1);
  const isSameBoard = (url: URL) => url.pathname === "/research"
    && url.searchParams.get("name") === data.name
    && url.searchParams.get("advisorId") === data.advisorId
    && url.searchParams.get("directionId") === data.directionId
    && url.searchParams.get("year") === String(data.year)
    && url.searchParams.get("mine") === "true"
    && url.searchParams.get("offset") === "1"
    && url.searchParams.get("studentId") === data.studentId;
  await expect(page).toHaveURL(isSameBoard);

  await taskLink.click();
  await expect(page).toHaveURL(researchUrl(`/tasks/${data.taskId}`));
  await expect(page.getByRole("heading", { name: data.taskTitle, exact: true })).toBeVisible();
  await page.goBack();
  await expect(page).toHaveURL(isSameBoard);
  await expect(name).toHaveValue(data.name);
  await expect(active.getByRole("button", { name: `收起 ${data.name}` })).toBeVisible();
  await expect(taskLink).toBeVisible();

  await active.getByRole("link", { name: data.name, exact: true }).click();
  await expect(page).toHaveURL(researchUrl(`/people/${data.studentId}`));
  await page.goBack();
  await expect(page).toHaveURL(isSameBoard);
  await expect(active).toBeVisible();
  await expect(taskLink).toBeVisible();

  await journalLink.click();
  await expect(page).toHaveURL((url) => url.pathname === "/journals"
    && url.searchParams.get("studentId") === data.studentId && url.searchParams.get("date") === data.journalDate);
  await page.goBack();
  await expect(page).toHaveURL(isSameBoard);
  await workLink.click();
  await expect(page).toHaveURL((url) => url.pathname === `/presentations/${data.presentationId}`);
  await page.goBack();
  await expect(page).toHaveURL(isSameBoard);

  await page.setViewportSize({ width: 390, height: 844 });
  const narrowName = active.getByRole("link", { name: data.name, exact: true });
  await narrowName.scrollIntoViewIfNeeded();
  await expect(narrowName).toBeInViewport();
  await taskLink.scrollIntoViewIfNeeded();
  await expect(taskLink).toBeInViewport();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
});

test("未展开的靠下学生行打开档案后，返回直接恢复到该行", async ({ researchPage }) => {
  const data = researchData<BoardFixture>();
  const page = await researchPage("advisor");
  await page.setViewportSize({ width: 1280, height: 280 });
  await openBoard(page);

  const lowerRow = personRow(board(page), page, data.unassignedId);
  const studentName = lowerRow.getByRole("link", { name: "科研未分配学生", exact: true });
  await expect(studentName).toBeVisible();
  await expect(studentName).not.toBeInViewport();
  await studentName.scrollIntoViewIfNeeded();
  await expect(studentName).toBeInViewport({ ratio: 1 });
  await studentName.click();
  await expect(page).toHaveURL(researchUrl(`/people/${data.unassignedId}`));

  await page.goBack();
  await expect(page).toHaveURL((url) => url.pathname === "/research"
    && url.searchParams.get("position") === data.unassignedId && !url.searchParams.has("studentId"));
  await expect(studentName).toBeInViewport({ ratio: 1 });
});

async function expectDenied(page: Page, data: BoardFixture) {
  await expect(boardEntry(page)).toHaveCount(0);
  await expect(page.getByText(data.thesisTitle, { exact: true })).toHaveCount(0);
  await expect(page.getByRole("alert")).toContainText("仅在组导师");
  for (const path of ["/api/research/board", `/api/research/board/${data.studentId}`]) {
    const response = await page.request.get(researchUrl(path));
    expect(response.status()).toBe(403);
    expect(await response.json()).toMatchObject({ code: "FORBIDDEN" });
  }
}

test("学生和纯管理员均看不到工作台入口，访问深链接和接口时被拒绝", async ({ researchPage }) => {
  const data = researchData<BoardFixture>();
  for (const role of ["student", "admin"]) {
    const page = await researchPage(role);
    await page.goto(researchUrl("/"));
    await expect(page).toHaveURL(researchUrl("/students"));
    await expect(boardEntry(page)).toHaveCount(0);
    await page.goto(researchUrl(`/research?studentId=${data.studentId}`));
    await expectDenied(page, data);
  }
});

test("有导师权限的管理员切换为学生后重开旧工作台，原有导师数据与入口均失效", async ({ researchPage }) => {
  const data = researchData<BoardFixture>();
  const page = await researchPage("peer");
  await openBoard(page);
  const active = personRow(board(page), page, data.studentId);
  await active.getByRole("button", { name: `展开 ${data.name}` }).click();
  await expect(page.getByRole("link", { name: data.otherTaskTitle, exact: true })).toBeVisible();
  const oldBoard = page.url();

  await nav(page).getByText("用户管理", { exact: true }).click();
  const account = personRow(page.getByRole("table"), page, data.studentId).getByRole("button", { name: "账号管理" });
  await account.hover();
  await page.getByRole("menuitem", { name: "切换至此身份" }).click();
  await expect(page.getByRole("button", { name: "退出切换" })).toBeVisible();
  await expect(boardEntry(page)).toHaveCount(0);
  await page.goto(oldBoard);
  await expectDenied(page, data);
  await expect(page.getByRole("link", { name: data.otherTaskTitle, exact: true })).toHaveCount(0);
});

test("导师从工作台处理已结任务的待审改期，回到原行后事项消失", async ({ researchPage }) => {
  const data = researchData<BoardFixture>();
  const page = await researchPage("advisor");
  await openBoard(page);
  const other = personRow(board(page), page, data.otherStudentId);
  await other.getByRole("button", { name: "展开 科研其他学生" }).click();
  const completed = page.getByRole("link", { name: data.completedTaskTitle, exact: true });
  await completed.click();
  await expect(page).toHaveURL(researchUrl(`/tasks/${data.completedTaskId}`));
  await page.getByRole("button", { name: "批准改期", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "批准改期", exact: true });
  const decision = page.waitForResponse((response) => response.request().method() === "POST"
    && new URL(response.url()).pathname.startsWith(`/api/tasks/${data.completedTaskId}/deadline-requests/`)
    && new URL(response.url()).pathname.endsWith("/decision"));
  await dialog.getByRole("button", { name: "批准改期", exact: true }).click();
  expect((await decision).status()).toBe(200);
  await expect(dialog).toBeHidden();

  await page.goBack();
  await expect(page).toHaveURL((url) => url.pathname === "/research"
    && url.searchParams.get("studentId") === data.otherStudentId);
  await expect(other.getByRole("button", { name: "收起 科研其他学生" })).toBeVisible();
  await expect(other).not.toContainText("改期待审");
  await expect(completed).toHaveCount(0);
});
