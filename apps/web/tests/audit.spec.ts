import { expect, test } from "@playwright/test";

test.use({ timezoneId: "UTC", launchOptions: { executablePath: process.env.LABTRACK_CHROMIUM } });

test("管理员在日志页筛选、前后翻页并看到查询反馈", async ({ context, page }) => {
  const origin = process.env.LABTRACK_PUBLIC_URL!;
  await context.addCookies([{ name: "labtrack_session", value: process.env.LABTRACK_BROWSER_SESSION!, url: origin }]);
  await page.goto(new URL("/audit", origin).href);

  const table = page.getByRole("table");
  const rows = table.getByRole("row").filter({ has: page.getByRole("cell") });
  const toolbar = page.getByRole("group", { name: "日志筛选" });
  const query = toolbar.getByRole("button", { name: "查询" });
  const target = toolbar.getByRole("textbox", { name: "目标 ID" });
  const start = toolbar.getByRole("combobox", { name: "开始时间" });
  const end = toolbar.getByRole("combobox", { name: "截止时间" });
  const pagination = page.getByRole("navigation", { name: "分页" });
  const previous = pagination.getByRole("button", { name: "上一页" });
  const next = pagination.getByRole("button", { name: "下一页" });
  const pageButton = (number: number) => pagination.getByRole("button", { name: `第${number}页` });
  const times = rows.locator("td:first-child");
  const auditResponse = () => page.waitForResponse(
    (response) => new URL(response.url()).pathname === "/api/admin/audit",
  );

  await expect(page.getByRole("heading", { name: "登录与操作日志", level: 1 })).toBeVisible();
  await expect(table.getByRole("columnheader")).toHaveText(["时间", "操作", "结果", "真实操作者", "有效操作者", "目标"]);
  await expect(rows).toHaveCount(15);
  await expect(previous).toBeDisabled();
  await expect(toolbar).toBeVisible();
  for (const name of ["记录类别", "结果"]) {
    await expect(toolbar.getByRole("combobox", { name, exact: true })).toHaveText(name);
  }
  for (const name of ["真实操作者", "有效操作者", "目标 ID", "开始时间", "截止时间"]) {
    await expect(toolbar.getByPlaceholder(name, { exact: true })).toBeVisible();
  }
  await expect(toolbar.locator("label")).toHaveCount(0);
  await toolbar.getByRole("combobox", { name: "记录类别" }).click();
  await page.getByRole("option", { name: "登录", exact: true }).click();
  await toolbar.getByRole("combobox", { name: "结果", exact: true }).click();
  await page.getByRole("option", { name: "拒绝", exact: true }).click();
  const targetId = "00000000-0000-4000-8000-000000000178";
  await target.fill(targetId);
  const [filtered] = await Promise.all([auditResponse(), query.click()]);
  const filtersUsed = { kind: "login", result: "denied", targetId };
  expect(Object.fromEntries(new URL(filtered.url()).searchParams)).toEqual(filtersUsed);
  const firstBatch = await filtered.json();
  const displayTimes = (items: Array<{ occurredAt: string }>) => page.evaluate(
    (isoTimes) => isoTimes.map((value) => new Date(Date.parse(value) + 8 * 3600_000)
      .toISOString().slice(0, 19).replace("T", " ")),
    items.map(({ occurredAt }) => occurredAt),
  );
  const initialTimes = await displayTimes(firstBatch.items);
  expect(initialTimes).toHaveLength(50);
  await expect(rows.first().getByRole("cell").last()).toHaveText(targetId);
  await expect(times).toHaveText(initialTimes.slice(0, 15));

  await target.fill("");
  await next.click();
  await expect(pageButton(2)).toHaveAttribute("aria-current", "page");
  await expect(times).toHaveText(initialTimes.slice(15, 30));
  await next.click();
  await expect(pageButton(3)).toHaveAttribute("aria-current", "page");
  await expect(times).toHaveText(initialTimes.slice(30, 45));

  const cursorRequest = (url: URL) => url.pathname === "/api/admin/audit" && url.searchParams.has("beforeId");
  await page.route(cursorRequest, (route) => route.abort("failed"), { times: 1 });
  await next.click();
  await expect(page.getByRole("alert")).toBeVisible();
  await expect(pageButton(3)).toHaveAttribute("aria-current", "page");
  await expect(times).toHaveText(initialTimes.slice(30, 45));

  const [last] = await Promise.all([auditResponse(), next.click()]);
  expect(Object.fromEntries(new URL(last.url()).searchParams)).toEqual({
    ...filtersUsed, beforeId: firstBatch.nextBeforeId,
  });
  const lastBatch = await last.json();
  const laterTimes = await displayTimes(lastBatch.items);
  expect(laterTimes).toHaveLength(2);
  await expect(pageButton(4)).toHaveAttribute("aria-current", "page");
  await expect(times).toHaveText([...initialTimes.slice(45), ...laterTimes]);
  await expect(next).toBeDisabled();
  await previous.click();
  await expect(pageButton(3)).toHaveAttribute("aria-current", "page");
  await expect(times).toHaveText(initialTimes.slice(30, 45));

  const desktop = page.viewportSize()!;
  await page.setViewportSize({ width: 320, height: 480 });
  await target.fill("无效");
  await query.evaluate((button) => button.scrollIntoView({ block: "center" }));
  await query.click();
  await expect(page.getByText("请核对填写的字段", { exact: true })).toBeInViewport();
  await expect(pagination).toContainText("3 / 4");
  await expect(times).toHaveText(initialTimes.slice(30, 45));
  await page.setViewportSize(desktop);

  await target.fill(targetId);
  await query.click();
  await expect(pageButton(1)).toHaveAttribute("aria-current", "page");
  await expect(times).toHaveText(initialTimes.slice(0, 15));
  await expect(previous).toBeDisabled();
  await expect(pageButton(4)).toBeEnabled();

  await target.fill("00000000-0000-4000-8000-000000000179");
  await query.click();
  await expect(table.getByText("没有符合条件的日志")).toBeVisible();
  await expect(page.getByText("请核对填写的字段", { exact: true })).toHaveCount(0);
  await expect(pagination).toHaveCount(0);

  await target.fill("");
  await toolbar.getByRole("combobox", { name: "结果", exact: true }).click();
  await page.getByRole("option", { name: "成功", exact: true }).click();
  for (const name of ["真实操作者", "有效操作者"]) {
    await toolbar.getByRole("combobox", { name }).fill("管理员");
    await page.getByRole("option", { name: "管理员 · admin@example.test" }).click();
  }
  await start.fill("2000-01-01 08:00");
  await end.fill("2090-01-01 08:00");
  await end.press("ArrowDown");
  const calendar = page.getByRole("dialog", { name: "截止时间 · 日历" });
  await calendar.getByRole("gridcell", { name: "2090-01-02" }).click();
  await calendar.getByLabel("时间", { exact: true }).fill("09:30");
  await calendar.getByRole("button", { name: "确定" }).click();
  const [named] = await Promise.all([auditResponse(), query.click()]);
  const filters = new URL(named.url()).searchParams;
  expect(filters.get("realAccountId")).toMatch(/^[\da-f-]{36}$/i);
  expect(filters.get("effectiveAccountId")).toBe(filters.get("realAccountId"));
  expect(filters.get("from")).toBe("2000-01-01T00:00:00.000Z");
  expect(filters.get("until")).toBe("2090-01-02T01:30:00.000Z");
  await expect(rows).toHaveCount(1);
  await expect(rows.first().getByRole("cell").nth(3)).toHaveText("管理员 · admin@example.test");
  await expect(rows.first().getByRole("cell").nth(4)).toHaveText("管理员 · admin@example.test");
  await expect(pageButton(1)).toHaveAttribute("aria-current", "page");
  await expect(previous).toBeDisabled();
  await expect(next).toBeDisabled();

  const dateQueries: string[] = [];
  page.on("request", (request) => {
    if (new URL(request.url()).pathname === "/api/admin/audit") dateQueries.push(request.url());
  });
  await start.fill("2000-01-01 25:00");
  await start.press("Tab");
  await expect(start).toHaveAttribute("aria-invalid", "true");
  await query.click();
  await expect(start).toBeFocused();

  const clearDates = toolbar.getByRole("button", { name: "清除日期" });
  await clearDates.first().click();
  await clearDates.first().click();
  await expect(start).toHaveValue("");
  await expect(end).toHaveValue("");
  const [cleared] = await Promise.all([auditResponse(), query.click()]);
  expect(dateQueries).toEqual([cleared.url()]);
  const clearedFilters = new URL(cleared.url()).searchParams;
  expect(clearedFilters.has("from")).toBe(false);
  expect(clearedFilters.has("until")).toBe(false);
});
