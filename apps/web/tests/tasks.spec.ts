import { expect, test } from "@playwright/test";

test.use({ launchOptions: { executablePath: process.env.LABTRACK_CHROMIUM } });

const origin = process.env.LABTRACK_PUBLIC_URL!;

test("管理员任务列表分页、组合筛选与站内返回时恢复焦点", async ({ context, page }) => {
  await context.addCookies([{ name: "labtrack_session", value: process.env.LABTRACK_BROWSER_SESSION!, url: origin }]);
  await page.setViewportSize({ width: 1440, height: 900 });
  let studentRequests = 0;
  let documents = 0;
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (url.pathname === "/api/people" && url.searchParams.get("kind") === "student") studentRequests += 1;
    if (request.resourceType() === "document") documents += 1;
  });
  await page.goto(new URL("/tasks", origin).href);

  await expect(page.getByRole("heading", { name: "任务", exact: true })).toBeVisible();

  const list = page.getByRole("region", { name: "任务列表", exact: true });
  const toolbar = list.getByRole("group", { name: "任务列表操作" });
  const rows = list.getByRole("link", { name: /^List task / });
  const pagination = list.getByRole("navigation", { name: "分页" });
  const search = toolbar.getByRole("textbox", { name: "搜索任务标题" });
  const assignee = toolbar.getByRole("combobox", { name: "执行人" });
  const status = toolbar.getByRole("combobox", { name: "状态", exact: true });
  const priority = toolbar.getByRole("combobox", { name: "优先级" });

  await expect(rows).toHaveCount(10);
  await expect(page.getByRole("button", { name: "交办任务", exact: true })).toBeVisible();

  await pagination.getByRole("button", { name: "下一页" }).click();
  await expect(rows).toHaveCount(3);

  await search.fill(" list TASK 03 ");
  await expect(rows).toHaveText(["List task 03"]);
  await expect(pagination).toContainText("1 / 1");
  const overdueRow = list.locator("> ul > li").filter({
    has: page.getByRole("link", { name: "List task 03", exact: true }),
  });
  await expect(overdueRow).toContainText("测试学生");
  await expect(overdueRow).toContainText("高");
  await expect(overdueRow.locator("time")).toHaveAttribute("datetime", "2020-01-02");
  await expect(overdueRow.getByText("待验收", { exact: true })).toBeVisible();
  await expect(overdueRow.getByText("已超期", { exact: true })).toBeVisible();

  await search.clear();
  await expect(rows).toHaveCount(10);

  await assignee.fill("毕业学生");
  await page.getByRole("option", { name: "毕业学生", exact: true }).click();
  await expect(rows).toHaveCount(2);

  const graduatedOverdue = list.locator("> ul > li").filter({
    has: page.getByRole("link", { name: "List task 01", exact: true }),
  });
  await expect(graduatedOverdue).toContainText("毕业学生");
  await expect(graduatedOverdue).toContainText("高");
  await expect(graduatedOverdue.locator("time")).toHaveAttribute("datetime", "2020-01-01");
  await expect(graduatedOverdue.getByText("进行中", { exact: true })).toBeVisible();
  await expect(graduatedOverdue.getByText("已超期", { exact: true })).toBeVisible();

  const graduatedDone = list.locator("> ul > li").filter({
    has: page.getByRole("link", { name: "List task 02", exact: true }),
  });
  await expect(graduatedDone).toContainText("低");
  await expect(graduatedDone.locator("time")).toHaveCount(0);
  await expect(graduatedDone.getByText("已完成", { exact: true })).toBeVisible();
  await expect(graduatedDone.getByText("已超期", { exact: true })).toHaveCount(0);

  await status.click();
  await page.getByRole("option", { name: "进行中", exact: true }).click();
  await expect(rows).toHaveText(["List task 01"]);

  await toolbar.getByRole("button", { name: "更多筛选", exact: true }).click();
  await priority.click();
  await page.getByRole("option", { name: "低", exact: true }).click();
  await expect(list.getByText("没有符合条件的任务")).toBeVisible();

  await priority.hover();
  await priority.locator("..").getByRole("button", { name: "清除选择" }).click();
  await expect(rows).toHaveText(["List task 01"]);

  await assignee.hover();
  await toolbar.locator(".lt-task-assignee-filter").getByRole("button", { name: "清除选择" }).click();
  await status.hover();
  await status.locator("..").getByRole("button", { name: "清除选择" }).click();
  await expect(rows).toHaveCount(10);

  await search.fill("List task 04");
  await expect(rows).toHaveText(["List task 04"]);
  const returnedRow = list.locator("> ul > li").filter({
    has: page.getByRole("link", { name: "List task 04", exact: true }),
  });
  await expect(returnedRow.getByText("已退回", { exact: true })).toBeVisible();
  await expect(returnedRow.getByText("已超期", { exact: true })).toHaveCount(0);
  await rows.first().click();
  await expect(page).toHaveURL(/\/tasks\/[\w-]+$/);
  await expect(page.getByRole("heading", { name: "List task 04", exact: true })).toBeVisible();
  await page.goBack();
  await expect(search).toHaveValue("List task 04");
  await expect(rows.first()).toBeFocused();
  expect(studentRequests).toBe(1);
  expect(documents).toBe(1);
});

test("学生视角仅显示本人任务，不显示执行人筛选，并可在工具栏新建任务", async ({ context, page }) => {
  await context.addCookies([{ name: "labtrack_session", value: process.env.LABTRACK_STUDENT_SESSION!, url: origin }]);
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(new URL("/tasks", origin).href);

  const list = page.getByRole("region", { name: "任务列表", exact: true });
  const toolbar = list.getByRole("group", { name: "任务列表操作" });
  const rows = list.getByRole("link", { name: /^List task / });
  const pagination = list.getByRole("navigation", { name: "分页" });

  await expect(toolbar.getByRole("combobox", { name: "执行人" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "新建任务", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "交办任务", exact: true })).toHaveCount(0);
  await expect(rows).toHaveCount(10);
  await expect(list.getByText("测试学生")).toHaveCount(0);
  await expect(list.getByText("毕业学生")).toHaveCount(0);

  await pagination.getByRole("button", { name: "下一页" }).click();
  await expect(rows).toHaveCount(1);

  await toolbar.getByRole("combobox", { name: "状态", exact: true }).click();
  await page.getByRole("option", { name: "待开始", exact: true }).click();
  await expect(rows).toHaveCount(2);
  await expect(pagination).toContainText("1 / 1");

  await toolbar.getByRole("textbox", { name: "搜索任务标题" }).fill("05");
  await expect(rows).toHaveText(["List task 05"]);
  const row05 = list.locator("> ul > li").filter({
    has: page.getByRole("link", { name: "List task 05", exact: true }),
  });
  await expect(row05).toContainText("低");
  await expect(row05.locator("time")).toHaveCount(0);
  await expect(row05.getByText("待开始", { exact: true })).toBeVisible();

  await page.getByRole("button", { name: "新建任务", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "新建任务" });
  await expect(dialog).toBeVisible();
  await dialog.getByRole("textbox", { name: "标题" }).fill("学生自建任务");
  await dialog.getByRole("button", { name: "创建任务", exact: true }).click();
  await expect(page).toHaveURL(/\/tasks\/[\w-]+$/);
  await expect(page.getByRole("heading", { name: "学生自建任务", exact: true })).toBeVisible();
});

test("900 px 和手机上任务卡片无横向溢出并可交办任务", async ({ context, page }) => {
  await context.addCookies([{ name: "labtrack_session", value: process.env.LABTRACK_BROWSER_SESSION!, url: origin }]);
  await page.setViewportSize({ width: 900, height: 844 });
  await page.goto(new URL("/tasks", origin).href);

  const list = page.getByRole("region", { name: "任务列表", exact: true });
  await expect(list.locator("> ul > li")).toHaveCount(10);
  await expect(list.locator(".lt-task-heading")).toBeHidden();
  const listBoxAt900 = (await list.boundingBox())!;
  expect(listBoxAt900.x + listBoxAt900.width).toBeLessThanOrEqual(900);
  expect(await list.evaluate((element) => element.scrollWidth)).toBeLessThanOrEqual(Math.ceil(listBoxAt900.width));

  await page.setViewportSize({ width: 390, height: 844 });
  const toolbar = list.getByRole("group", { name: "任务列表操作" });
  const assign = page.getByRole("button", { name: "交办任务", exact: true });
  await expect(assign).toBeVisible();
  await expect(toolbar.getByRole("combobox", { name: "执行人" })).toBeHidden();
  await toolbar.getByRole("button", { name: "筛选", exact: true }).click();
  await expect(toolbar.getByRole("combobox", { name: "执行人" })).toBeEnabled();
  await expect(list.locator("> ul > li")).toHaveCount(10);

  const listBox = (await list.boundingBox())!;
  expect(listBox.x + listBox.width).toBeLessThanOrEqual(390);
  expect(await list.evaluate((element) => element.scrollWidth)).toBeLessThanOrEqual(Math.ceil(listBox.width));

  await assign.click();
  const dialog = page.getByRole("dialog", { name: "交办任务" });
  await expect(dialog).toBeVisible();
  await dialog.getByRole("combobox", { name: "执行人" }).fill("测试学生");
  await page.getByRole("option", { name: "测试学生", exact: true }).click();
  await dialog.getByRole("textbox", { name: "标题" }).fill("工具栏交办任务");
  await dialog.getByRole("button", { name: "创建任务", exact: true }).click();
  await expect(page).toHaveURL(/\/tasks\/[\w-]+$/);
  await expect(page.getByRole("heading", { name: "工具栏交办任务", exact: true })).toBeVisible();
});

test("任务列表区分无任务、任务读取失败和执行人选项失败", async ({ context, page }) => {
  await context.addCookies([{ name: "labtrack_session", value: process.env.LABTRACK_STUDENT_SESSION!, url: origin }]);
  await page.route("**/api/tasks/summaries?*", (route) => route.fulfill({ json: { items: [], total: 0 } }), { times: 1 });
  await page.goto(new URL("/tasks", origin).href);
  await expect(page.getByText("暂无任务")).toBeVisible();

  await page.route("**/api/tasks/summaries?*", (route) => route.abort("failed"));
  await page.reload();
  await expect(page.getByRole("alert")).toContainText("无法读取任务");
  await expect(page.getByText("暂无任务")).toHaveCount(0);
  await page.unroute("**/api/tasks/summaries?*");

  await context.clearCookies();
  await context.addCookies([{ name: "labtrack_session", value: process.env.LABTRACK_BROWSER_SESSION!, url: origin }]);
  await page.route("**/api/people?kind=student&publicOnly=true", (route) => route.abort("failed"));
  await page.goto(new URL("/tasks", origin).href);

  await expect(page.getByRole("alert")).toContainText("无法读取执行人");
  await expect(page.getByRole("combobox", { name: "执行人" })).toBeDisabled();
  await expect(page.getByRole("combobox", { name: "状态", exact: true })).toBeEnabled();
  await page.getByRole("textbox", { name: "搜索任务标题" }).fill("List task 04");
  await expect(page.getByRole("link", { name: "List task 04", exact: true })).toBeVisible();
});
