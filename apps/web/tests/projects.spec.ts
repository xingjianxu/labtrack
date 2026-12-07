import { expect, test } from "@playwright/test";

test.use({ launchOptions: { executablePath: process.env.LABTRACK_CHROMIUM } });

test("项目台账在窄屏工具栏登记、按名称或资助编号搜索并分页", async ({ context, page }) => {
  const origin = process.env.LABTRACK_PUBLIC_URL!;
  await context.addCookies([{ name: "labtrack_session", value: process.env.LABTRACK_BROWSER_SESSION!, url: origin }]);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(new URL("/projects", origin).href);

  const toolbar = page.getByRole("group", { name: "项目台账操作" });
  const register = toolbar.getByRole("button", { name: "登记项目" });
  const search = toolbar.getByRole("textbox", { name: "项目名称或资助编号" });
  const pagination = page.getByRole("navigation", { name: "分页" });
  const rows = page.getByRole("link", { name: /^Ledger project / });

  await expect(toolbar).toBeVisible();
  await expect(page.locator("table")).toHaveCount(0);
  await expect(rows).toHaveCount(10);
  await expect(rows.first()).toHaveText("Ledger project 11");
  const projectWithFundingNumber = page.getByRole("listitem").filter({
    has: page.getByRole("link", { name: "Ledger project 01", exact: true }),
  });
  await expect(projectWithFundingNumber.getByRole("list").locator(".mt-inline-list-content")).toHaveText([
    "张导师", "FUND-01", "2026-01",
  ]);
  await expect(projectWithFundingNumber.locator("time")).toHaveAttribute("datetime", "2026-01");

  await pagination.getByRole("button", { name: "下一页" }).click();
  await expect(rows).toHaveText(["Ledger project 10", "Ledger project 12"]);
  const lastRow = page.getByRole("listitem").filter({
    has: page.getByRole("link", { name: "Ledger project 12", exact: true }),
  });
  await expect(lastRow.getByRole("list").locator(".mt-inline-list-content")).toHaveText(["张导师"]);
  await search.fill(" ledger PROJECT ");
  await expect(rows).toHaveCount(10);
  await expect(rows.first()).toHaveText("Ledger project 11");
  await expect(pagination).toContainText("1 / 2");
  await search.fill(" ledger PROJECT 12 ");
  await expect(rows).toHaveText(["Ledger project 12"]);
  await search.fill("fund-01");
  await expect(rows).toHaveText(["Ledger project 01"]);
  await search.fill("没有这个项目");
  await expect(page.getByText("没有符合搜索条件的项目")).toBeVisible();
  await toolbar.getByRole("button", { name: "清除内容" }).click();
  await expect(rows).toHaveCount(10);
  await expect(pagination).toContainText("1 / 2");

  await rows.first().click();
  await expect(page).toHaveURL(/\/projects\/[\w-]+$/);
  await expect(page.getByRole("heading", { name: "Ledger project 11" })).toBeVisible();
  await expect(page.getByText("负责人", { exact: true })).toBeVisible();
  await expect(page.getByText("资助编号", { exact: true })).toBeVisible();

  await page.goto(new URL("/projects", origin).href);
  await register.click();
  const dialog = page.getByRole("dialog", { name: "登记项目" });
  await dialog.getByRole("textbox", { name: "项目名称" }).fill("工具栏登记项目");
  await dialog.getByRole("combobox", { name: "负责人" }).click();
  await page.getByRole("option", { name: /张导师/ }).click();
  await dialog.getByRole("button", { name: "保存" }).click();
  await expect(page).toHaveURL(/\/projects\/[\w-]+$/);
  await expect(page.getByRole("heading", { name: "工具栏登记项目" })).toBeVisible();
});

test("项目台账在工具栏叠加主持人、立项时间、资助来源和关键词", async ({ context, page }) => {
  const origin = process.env.LABTRACK_PUBLIC_URL!;
  await context.addCookies([{ name: "labtrack_session", value: process.env.LABTRACK_BROWSER_SESSION!, url: origin }]);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(new URL("/projects", origin).href);

  const toolbar = page.getByRole("group", { name: "项目台账操作" });
  const leader = toolbar.getByRole("combobox", { name: "主持人" });
  const start = toolbar.getByRole("combobox", { name: "立项时间 · 开始月份" });
  const end = toolbar.getByRole("combobox", { name: "立项时间 · 结束月份" });
  const source = toolbar.getByRole("textbox", { name: "资助来源" });
  const search = toolbar.getByRole("textbox", { name: "项目名称或资助编号" });
  const rows = page.getByRole("link", { name: /^Ledger project / });

  await expect(page.getByRole("heading", { name: "项目台账" })).toBeVisible();
  await expect(toolbar.getByText("立项时间", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "下一页" }).click();
  await expect(rows).toHaveText(["Ledger project 10", "Ledger project 12"]);
  await leader.fill("毕业学生");
  await page.getByRole("option", { name: "毕业学生", exact: true }).click();
  await expect(rows).toHaveText(["Ledger project 10"]);
  await leader.fill("张导师");
  await page.getByRole("option", { name: "张导师", exact: true }).click();
  await expect(rows.first()).toHaveText("Ledger project 11");
  await expect(rows).toHaveCount(10);

  await source.fill(" rESEARCH ");
  await expect(rows).toHaveText(["Ledger project 11", "Ledger project 01"]);
  await start.fill("2026-02");
  await start.press("Enter");
  await end.fill("2026-02");
  await end.press("Enter");
  await expect(rows).toHaveText(["Ledger project 11"]);
  await search.fill("FUND-01");
  await expect(page.getByText("没有符合搜索条件的项目")).toBeVisible();
  await toolbar.getByRole("button", { name: "清除日期" }).click();
  await expect(rows).toHaveText(["Ledger project 01"]);
  await search.fill("FUND-02");
  await expect(page.getByText("没有符合搜索条件的项目")).toBeVisible();
  await toolbar.getByRole("button", { name: "清除资助来源" }).click();
  await expect(source).toHaveValue("");
  await expect(rows).toHaveText(["Ledger project 02"]);
  expect(await toolbar.evaluate((element) => element.scrollWidth)).toBeLessThanOrEqual(
    Math.ceil((await toolbar.boundingBox())!.width),
  );
});

test("普通学生只能搜索自己参与的项目，读取失败时显示错误", async ({ context, page }) => {
  const origin = process.env.LABTRACK_PUBLIC_URL!;
  await context.addCookies([{ name: "labtrack_session", value: process.env.LABTRACK_STUDENT_SESSION!, url: origin }]);
  await page.goto(new URL("/projects", origin).href);

  const toolbar = page.getByRole("group", { name: "项目台账操作" });
  const search = toolbar.getByRole("textbox", { name: "项目名称或资助编号" });
  const rows = page.getByRole("link", { name: /^Ledger project / });
  await expect(search).toBeVisible();
  await expect(rows).toHaveText(["Ledger project 01"]);
  await expect(page.getByRole("button", { name: "登记项目" })).toHaveCount(0);

  const source = toolbar.getByRole("textbox", { name: "资助来源" });
  await source.fill("Research Fund");
  await expect(rows).toHaveText(["Ledger project 01"]);
  await source.fill("无匹配来源");
  await expect(page.getByText("没有符合搜索条件的项目")).toBeVisible();
  await source.clear();
  await expect(rows).toHaveText(["Ledger project 01"]);

  await search.fill("FUND-11");
  await expect(page.getByText("没有符合搜索条件的项目")).toBeVisible();

  await page.route("**/api/projects?q=offline", (route) => route.abort("failed"));
  await search.fill("offline");
  await expect(page.getByText("无法读取项目台账")).toBeVisible();
  await toolbar.getByRole("button", { name: "清除内容" }).click();
  await expect(rows).toHaveText(["Ledger project 01"]);
});
