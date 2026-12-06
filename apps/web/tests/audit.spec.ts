import { expect, test } from "@playwright/test";

test.use({ timezoneId: "UTC", launchOptions: { executablePath: process.env.LABTRACK_CHROMIUM } });

test("管理员在日志表格内筛选、加载更早记录并看到查询反馈", async ({ context, page }) => {
  const origin = process.env.LABTRACK_PUBLIC_URL!;
  await context.addCookies([{ name: "labtrack_session", value: process.env.LABTRACK_BROWSER_SESSION!, url: origin }]);
  await page.goto(new URL("/audit", origin).href);

  const table = page.getByRole("table");
  const rows = table.getByRole("row").filter({ has: page.getByRole("cell") });
  const toolbar = page.getByRole("group", { name: "日志筛选" });
  const query = toolbar.getByRole("button", { name: "查询" });
  const target = toolbar.getByRole("textbox", { name: "目标 ID" });
  const more = page.getByRole("button", { name: "加载更多" });
  const auditResponse = () => page.waitForResponse(
    (response) => new URL(response.url()).pathname === "/api/admin/audit",
  );

  await expect(table.getByRole("columnheader")).toHaveText(["时间", "操作", "结果", "真实操作者", "有效操作者", "目标"]);
  await expect(rows).toHaveCount(50);
  await expect(toolbar).toBeVisible();
  await toolbar.getByRole("combobox", { name: "记录类别" }).click();
  await page.getByRole("option", { name: "登录", exact: true }).click();
  await toolbar.getByRole("combobox", { name: "结果", exact: true }).click();
  await page.getByRole("option", { name: "拒绝", exact: true }).click();
  const targetId = "00000000-0000-4000-8000-000000000178";
  await target.fill(targetId);
  const [filtered] = await Promise.all([auditResponse(), query.click()]);
  expect(Object.fromEntries(new URL(filtered.url()).searchParams)).toEqual({
    kind: "login", result: "denied", targetId,
  });
  await expect(rows).toHaveCount(50);
  await expect(rows.first().getByRole("cell").last()).toHaveText(targetId);
  const firstTime = await rows.first().getByRole("cell").first().innerText();
  await target.fill("");
  await more.click();
  await expect(rows).toHaveCount(52);
  await expect(rows.first().getByRole("cell").first()).toHaveText(firstTime);
  await expect(more).toHaveCount(0);

  await target.fill(targetId);
  await query.click();
  await expect(rows).toHaveCount(50);
  const desktop = page.viewportSize()!;
  await page.setViewportSize({ width: 320, height: 480 });
  await target.fill("无效");
  await query.evaluate((button) => button.scrollIntoView({ block: "center" }));
  await query.click();
  await expect(page.getByText("请核对填写的字段", { exact: true })).toBeInViewport();
  await page.setViewportSize(desktop);

  await target.fill("00000000-0000-4000-8000-000000000179");
  await query.click();
  await expect(table.getByText("没有符合条件的日志")).toBeVisible();
  await expect(page.getByText("请核对填写的字段", { exact: true })).toHaveCount(0);
  await expect(more).toHaveCount(0);

  await target.fill("");
  await toolbar.getByRole("combobox", { name: "结果", exact: true }).click();
  await page.getByRole("option", { name: "成功", exact: true }).click();
  for (const name of ["真实操作者", "有效操作者"]) {
    await toolbar.getByRole("combobox", { name }).fill("管理员");
    await page.getByRole("option", { name: "管理员 · admin@example.test" }).click();
  }
  await toolbar.getByLabel("开始时间").fill("2000-01-01T00:00");
  await toolbar.getByLabel("截止时间").fill("2090-01-01T00:00");
  const [named] = await Promise.all([auditResponse(), query.click()]);
  const filters = new URL(named.url()).searchParams;
  expect(filters.get("realAccountId")).toMatch(/^[\da-f-]{36}$/i);
  expect(filters.get("effectiveAccountId")).toBe(filters.get("realAccountId"));
  expect(filters.get("from")).toBe("2000-01-01T00:00:00.000Z");
  expect(filters.get("until")).toBe("2090-01-01T00:00:00.000Z");
  await expect(rows.first().getByRole("cell").nth(3)).toHaveText("管理员 · admin@example.test");
  await expect(rows.first().getByRole("cell").nth(4)).toHaveText("管理员 · admin@example.test");
});
