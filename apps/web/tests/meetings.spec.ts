import { expect, test } from "@playwright/test";

test.use({ launchOptions: { executablePath: process.env.LABTRACK_CHROMIUM } });

const origin = process.env.LABTRACK_PUBLIC_URL!;

test("组会列表和月历两栏显示，支持分页、主题搜索和按日查看多场组会", async ({ context, page }) => {
  await context.addCookies([{ name: "labtrack_session", value: process.env.LABTRACK_STUDENT_SESSION!, url: origin }]);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.clock.setFixedTime(new Date("2026-12-06T12:00:00Z"));
  await page.goto(new URL("/meetings", origin).href);

  const toolbar = page.getByRole("group", { name: "组会列表操作" });
  const calendar = page.getByRole("region", { name: "组会日历" });
  const list = page.getByRole("region", { name: "组会列表", exact: true });
  const rows = list.getByRole("link", { name: /^Calendar meeting / });
  const pagination = list.getByRole("navigation", { name: "分页" });
  const search = toolbar.getByRole("textbox", { name: "搜索组会主题" });

  await expect(rows).toHaveCount(10);
  const listBox = (await list.boundingBox())!;
  const calendarBox = (await calendar.boundingBox())!;
  expect(listBox.x + listBox.width).toBeLessThanOrEqual(calendarBox.x);
  expect(listBox.y).toBe(calendarBox.y);
  expect(calendarBox.width).toBeLessThan(listBox.width);
  await expect(toolbar.getByRole("button", { name: "安排组会" })).toHaveCount(0);
  await expect(list.getByRole("listitem").first()).toContainText("参会 2 人");
  await expect(list.getByRole("listitem").first()).toContainText("汇报 0 份");

  const meetingDay = calendar.getByRole("button", { name: "2026-12-08" });
  await expect(meetingDay).toContainText("2 场");
  expect((await meetingDay.boundingBox())!.height).toBeLessThan(64);
  await expect(list.getByRole("link", { name: "Calendar meeting 02" })).toHaveCount(0);
  await pagination.getByRole("button", { name: "下一页" }).click();
  await expect(rows).toHaveCount(2);
  await search.fill(" CALENDAR meeting ");
  await expect(rows).toHaveCount(10);
  await meetingDay.click();
  await expect(rows).toHaveCount(2);
  await expect(meetingDay).not.toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  await expect(list.locator("time[datetime='2026-12-08']")).toHaveCount(2);
  await search.fill("meeting 02");
  await expect(rows).toHaveText(["Calendar meeting 02"]);
  await expect(meetingDay).toContainText("2 场");
  await calendar.getByRole("button", { name: "下一月" }).click();
  await expect(rows).toHaveText(["Calendar meeting 02"]);
  await expect(calendar.getByRole("button", { name: "2027-01-08" })).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  const januaryMeeting = calendar.getByRole("button", { name: "2027-01-04" });
  await expect(januaryMeeting).toContainText("1 场");
  await januaryMeeting.click();
  await expect(list.getByText("没有符合条件的组会")).toBeVisible();
  await toolbar.getByRole("button", { name: "清除日期筛选" }).press("Enter");
  await expect(search).toBeFocused();
  await expect(rows).toHaveText(["Calendar meeting 02"]);
  await expect(januaryMeeting).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");

  await rows.first().click();
  await expect(page).toHaveURL(/\/meetings\/[\w-]+$/);
  await expect(page.getByRole("heading", { name: "Calendar meeting 02" })).toBeVisible();
});

test("组会两栏在窄屏堆叠，管理员可从工具栏安排组会", async ({ context, page }) => {
  await context.addCookies([{ name: "labtrack_session", value: process.env.LABTRACK_BROWSER_SESSION!, url: origin }]);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(new URL("/meetings", origin).href);

  const list = page.getByRole("region", { name: "组会列表", exact: true });
  const calendar = page.getByRole("region", { name: "组会日历" });
  const toolbar = list.getByRole("group", { name: "组会列表操作" });
  const schedule = toolbar.getByRole("button", { name: "安排组会" });
  await expect(schedule).toBeVisible();
  await expect(calendar.getByRole("grid")).toBeVisible();
  await expect(list.getByRole("link", { name: /^Calendar meeting / })).toHaveCount(10);
  const listBox = (await list.boundingBox())!;
  const calendarBox = (await calendar.boundingBox())!;
  expect(listBox.y + listBox.height).toBeLessThanOrEqual(calendarBox.y);
  expect(calendarBox.x + calendarBox.width).toBeLessThanOrEqual(390);
  expect(await list.evaluate((element) => element.scrollWidth)).toBeLessThanOrEqual(Math.ceil(listBox.width));
  expect(await calendar.evaluate((element) => element.scrollWidth)).toBeLessThanOrEqual(Math.ceil(calendarBox.width));

  await schedule.click();
  const dialog = page.getByRole("dialog", { name: "安排组会" });
  await expect(dialog).toBeVisible();
  await dialog.getByRole("textbox", { name: "主题" }).fill("工具栏安排组会");
  await dialog.getByRole("button", { name: "创建组会" }).click();
  await expect(page).toHaveURL(/\/meetings\/[\w-]+$/);
  await expect(page.getByRole("heading", { name: "工具栏安排组会" })).toBeVisible();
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
