import { expect, test } from "@playwright/test";

test.use({ launchOptions: { executablePath: process.env.LABTRACK_CHROMIUM } });

const origin = process.env.LABTRACK_PUBLIC_URL!;

test("组会单栏列表支持分页、汇报学生、举行日期范围和主题组合筛选", async ({ context, page }) => {
  await context.addCookies([{ name: "labtrack_session", value: process.env.LABTRACK_STUDENT_SESSION!, url: origin }]);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.clock.setFixedTime(new Date("2026-12-06T12:00:00Z"));
  await page.goto(new URL("/meetings", origin).href);

  const list = page.getByRole("region", { name: "组会列表", exact: true });
  const toolbar = list.getByRole("group", { name: "组会列表操作" });
  const rows = list.getByRole("link", { name: /^Calendar meeting / });
  const pagination = list.getByRole("navigation", { name: "分页" });
  const search = toolbar.getByRole("textbox", { name: "搜索组会主题" });
  const student = toolbar.getByRole("combobox", { name: "汇报学生" });
  const start = toolbar.getByRole("combobox", { name: "举行日期范围 · 开始日期" });
  const end = toolbar.getByRole("combobox", { name: "举行日期范围 · 结束日期" });

  await expect(rows).toHaveCount(10);
  await expect(page.getByRole("region", { name: "组会日历" })).toHaveCount(0);
  await expect(toolbar.getByRole("button", { name: "安排组会" })).toHaveCount(0);
  await expect(list.getByRole("listitem").first()).toContainText("参会 3 人");
  await expect(list.getByRole("listitem").first()).toContainText("汇报 1 份");
  await pagination.getByRole("button", { name: "下一页" }).click();
  await expect(rows).toHaveCount(2);
  await search.fill(" CALENDAR meeting ");
  await expect(rows).toHaveCount(10);

  await student.fill("测试学生");
  await page.getByRole("option", { name: "测试学生", exact: true }).click();
  await expect(rows).toHaveText(["Calendar meeting 12", "Calendar meeting 04", "Calendar meeting 02"]);
  await start.fill("2026-12-08");
  await start.press("Enter");
  await end.fill("2026-12-12");
  await end.press("Enter");
  await expect(rows).toHaveText(["Calendar meeting 04", "Calendar meeting 02"]);

  await search.fill(" MEETING 02 ");
  await expect(rows).toHaveText(["Calendar meeting 02"]);
  await search.fill("meeting 03");
  await expect(list.getByText("没有符合条件的组会")).toBeVisible();
  await student.hover();
  await toolbar.getByRole("button", { name: "清除选择" }).click();
  await expect(rows).toHaveText(["Calendar meeting 03"]);
  await search.clear();
  await expect(rows).toHaveText(["Calendar meeting 04", "Calendar meeting 03", "Calendar meeting 02"]);

  await student.fill("毕业学生");
  await page.getByRole("option", { name: "毕业学生", exact: true }).click();
  await expect(rows).toHaveText(["Calendar meeting 03"]);
  await toolbar.getByRole("button", { name: "清除日期" }).click();
  await expect(rows).toHaveText(["Calendar meeting 01", "Calendar meeting 03"]);
  await rows.last().click();
  await expect(page).toHaveURL(/\/meetings\/[\w-]+$/);
  await expect(page.getByRole("heading", { name: "Calendar meeting 03" })).toBeVisible();
});

test("窄屏组会工具栏可以筛选和安排组会", async ({ context, page }) => {
  await context.addCookies([{ name: "labtrack_session", value: process.env.LABTRACK_BROWSER_SESSION!, url: origin }]);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.clock.setFixedTime(new Date("2026-12-29T18:00:00Z"));
  await page.goto(new URL("/meetings", origin).href);

  const list = page.getByRole("region", { name: "组会列表", exact: true });
  const toolbar = list.getByRole("group", { name: "组会列表操作" });
  const schedule = toolbar.getByRole("button", { name: "安排组会" });
  await expect(schedule).toBeVisible();
  await expect(toolbar.getByRole("combobox", { name: "汇报学生" })).toBeEnabled();
  await expect(toolbar.getByRole("combobox", { name: "举行日期范围 · 结束日期" })).toBeVisible();
  await expect(list.getByRole("link", { name: /^Calendar meeting / })).toHaveCount(10);
  const listBox = (await list.boundingBox())!;
  expect(listBox.x + listBox.width).toBeLessThanOrEqual(390);
  expect(await list.evaluate((element) => element.scrollWidth)).toBeLessThanOrEqual(Math.ceil(listBox.width));

  await schedule.click();
  const dialog = page.getByRole("dialog", { name: "安排组会" });
  await expect(dialog).toBeVisible();
  const timeLabel = "开始时刻（北京时间）";
  await dialog.getByLabel(timeLabel).fill("00:35");
  await dialog.getByRole("textbox", { name: "主题" }).fill("工具栏安排组会");
  await dialog.getByRole("button", { name: "创建组会" }).click();
  await expect(page).toHaveURL(/\/meetings\/[\w-]+$/);
  await expect(page.getByRole("heading", { name: "工具栏安排组会" })).toBeVisible();
  await expect(page.locator('time[datetime="2026-12-29T16:35:00Z"]')).toHaveText("2026-12-30 00:35");

  await page.getByRole("button", { name: "编辑信息" }).click();
  const edit = page.getByRole("dialog", { name: "编辑组会信息" });
  await expect(edit.getByLabel(timeLabel)).toHaveValue("00:35");
  await edit.getByLabel(timeLabel).fill("15:20");
  await edit.getByRole("button", { name: "保存" }).click();
  await expect(page.locator('time[datetime="2026-12-30T07:20:00Z"]')).toHaveText("2026-12-30 15:20");

  await page.goto(new URL("/meetings", origin).href);
  const meeting = list.getByRole("listitem").filter({ hasText: "工具栏安排组会" });
  await expect(meeting.locator("time")).toHaveText("2026-12-30 15:20");
  await meeting.getByRole("link", { name: "工具栏安排组会" }).click();
  await page.getByRole("button", { name: "编辑信息" }).click();
  await edit.getByLabel(timeLabel).fill("");
  await edit.getByRole("button", { name: "保存" }).click();
  await expect(page.locator('time[datetime="2026-12-30"]')).toHaveText("2026-12-30");
});

test("组会列表区分无排期和请求失败", async ({ context, page }) => {
  await context.addCookies([{ name: "labtrack_session", value: process.env.LABTRACK_STUDENT_SESSION!, url: origin }]);
  await page.route("**/api/meetings", (route) => route.fulfill({ json: [] }), { times: 1 });
  await page.goto(new URL("/meetings", origin).href);
  await expect(page.getByText("暂无组会排期")).toBeVisible();

  await page.route("**/api/meetings", (route) => route.abort("failed"));
  await page.reload();
  await expect(page.getByRole("alert")).toContainText("无法读取组会列表");
  await expect(page.getByText("暂无组会排期")).toHaveCount(0);
});

test("学生选项读取失败后仍可查询组会主题", async ({ context, page }) => {
  await context.addCookies([{ name: "labtrack_session", value: process.env.LABTRACK_STUDENT_SESSION!, url: origin }]);
  await page.route("**/api/people?kind=student", (route) => route.abort("failed"));
  await page.goto(new URL("/meetings", origin).href);

  await expect(page.getByRole("alert")).toContainText("无法读取汇报学生");
  await expect(page.getByRole("combobox", { name: "汇报学生" })).toBeDisabled();
  await expect(page.getByRole("combobox", { name: "举行日期范围 · 开始日期" })).toBeEnabled();
  await page.getByRole("textbox", { name: "搜索组会主题" }).fill("Calendar meeting 02");
  await expect(page.getByRole("link", { name: "Calendar meeting 02" })).toBeVisible();
});
