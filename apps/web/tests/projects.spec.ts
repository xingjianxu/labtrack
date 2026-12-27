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
  await expect(rows).toHaveText(["Ledger project 10", "Ledger project 13", "Ledger project 12"]);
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

  await page.goBack();
  await expect(rows.first()).toHaveText("Ledger project 11");
  await search.fill("Ledger project");
  await expect.poll(() => new URL(page.url()).searchParams.get("q")).toBe("Ledger project");
  await pagination.getByRole("button", { name: "下一页" }).click();
  await expect(pagination).toContainText("2 / 2");
  const filteredLedger = page.url();
  await rows.first().click();
  await expect(page).toHaveURL(/\/projects\/[\w-]+$/);
  await page.goBack();
  await expect(page).toHaveURL(filteredLedger);
  await expect(search).toHaveValue("Ledger project");
  await expect(pagination).toContainText("2 / 2");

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

test("项目台账多选立项年份并叠加主持人、资助来源和关键词", async ({ context, page }) => {
  const origin = process.env.LABTRACK_PUBLIC_URL!;
  await context.addCookies([{ name: "labtrack_session", value: process.env.LABTRACK_BROWSER_SESSION!, url: origin }]);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(new URL("/projects", origin).href);

  const toolbar = page.getByRole("group", { name: "项目台账操作" });
  const leader = toolbar.getByRole("combobox", { name: "主持人" });
  const years = toolbar.getByRole("combobox", { name: "立项年份" });
  const options = page.getByRole("listbox").getByRole("option");
  const yearControl = years.locator("..");
  const clearYears = yearControl.getByRole("button", { name: "清除选择" });
  const source = toolbar.getByRole("textbox", { name: "资助来源" });
  const search = toolbar.getByRole("textbox", { name: "项目名称或资助编号" });
  const pagination = page.getByRole("navigation", { name: "分页" });
  const nextPage = pagination.getByRole("button", { name: "下一页" });
  const rows = page.getByRole("link", { name: /^Ledger project / });

  await expect(page.getByRole("heading", { name: "项目台账" })).toBeVisible();
  await nextPage.click();
  await expect(rows).toHaveText(["Ledger project 10", "Ledger project 13", "Ledger project 12"]);

  await years.click();
  await expect(options).toHaveText(["2026年", "2025年", "2024年"]);
  await options.getByText("2024年", { exact: true }).click();
  await years.press("Escape");
  await expect(rows).toHaveText(["Ledger project 08", "Ledger project 10", "Ledger project 13"]);
  await years.click();
  await options.getByText("2026年", { exact: true }).click();
  await years.press("Escape");
  await expect(rows).toHaveText([
    "Ledger project 11", "Ledger project 01", "Ledger project 02", "Ledger project 03",
    "Ledger project 04", "Ledger project 05", "Ledger project 06", "Ledger project 07",
    "Ledger project 08", "Ledger project 10",
  ]);
  await nextPage.click();
  await expect(rows).toHaveText(["Ledger project 13"]);
  await years.click();
  await options.getByText("2025年", { exact: true }).click();
  await years.press("Escape");
  await expect(pagination).toContainText("1 / 2");
  await expect(rows.first()).toHaveText("Ledger project 11");

  await nextPage.click();
  await expect(pagination).toContainText("2 / 2");
  await yearControl.hover();
  await clearYears.click();
  await expect(pagination).toContainText("1 / 2");
  await expect(rows.first()).toHaveText("Ledger project 11");

  await years.click();
  await options.getByText("2024年", { exact: true }).click();
  await options.getByText("2026年", { exact: true }).click();
  await years.press("Escape");
  await leader.fill("张导师");
  await page.getByRole("option", { name: "张导师", exact: true }).click();
  await expect(rows).toHaveCount(10);
  await expect(page.getByRole("link", { name: "Ledger project 10", exact: true })).toHaveCount(0);
  await source.fill(" rESEARCH ");
  await expect(rows).toHaveText(["Ledger project 11", "Ledger project 01", "Ledger project 08"]);
  await years.click();
  await expect(options).toHaveText(["2026年", "2025年", "2024年"]);
  await years.press("Escape");
  await toolbar.getByRole("button", { name: "移除 2026年" }).click();
  await expect(rows).toHaveText(["Ledger project 08"]);
  await search.fill("FUND-01");
  await expect(page.getByText("没有符合搜索条件的项目")).toBeVisible();
  await yearControl.hover();
  await clearYears.click();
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
  await page.route((url) => url.pathname === "/api/projects" && !url.searchParams.has("q"),
    (route) => route.abort("failed"), { times: 1 });
  await page.route("**/api/projects/start-years", (route) => route.abort("failed"), { times: 1 });
  await page.goto(new URL("/projects", origin).href);

  const toolbar = page.getByRole("group", { name: "项目台账操作" });
  const search = toolbar.getByRole("textbox", { name: "项目名称或资助编号" });
  const years = toolbar.getByRole("combobox", { name: "立项年份" });
  const rows = page.getByRole("link", { name: /^Ledger project / });
  await expect(page.getByText("无法读取项目台账")).toBeVisible();
  await search.fill("FUND-01");
  await expect(rows).toHaveText(["Ledger project 01"]);
  await expect(page.getByRole("button", { name: "登记项目" })).toHaveCount(0);
  await expect(toolbar.getByText("无法读取立项年份")).toBeVisible();
  await toolbar.getByRole("button", { name: "重试" }).click();

  await years.click();
  const options = page.getByRole("listbox").getByRole("option");
  await expect(options).toHaveText(["2026年"]);
  await options.first().click();
  await years.press("Escape");
  await expect(rows).toHaveText(["Ledger project 01"]);
  await toolbar.getByRole("button", { name: "清除内容" }).click();
  await expect(search).toHaveValue("");
  await expect(rows).toHaveText(["Ledger project 01"]);

  const source = toolbar.getByRole("textbox", { name: "资助来源" });
  await source.fill("Research Fund");
  await expect(rows).toHaveText(["Ledger project 01"]);
  await source.fill("无匹配来源");
  await expect(page.getByText("没有符合搜索条件的项目")).toBeVisible();
  await source.clear();
  await expect(rows).toHaveText(["Ledger project 01"]);

  await search.fill("FUND-11");
  await expect(page.getByText("没有符合搜索条件的项目")).toBeVisible();

  await page.route((url) => url.pathname === "/api/projects" && url.searchParams.get("q") === "offline", (route) => route.abort("failed"));
  await search.fill("offline");
  await expect(page.getByText("无法读取项目台账")).toBeVisible();
  await toolbar.getByRole("button", { name: "清除内容" }).click();
  await expect(rows).toHaveText(["Ledger project 01"]);
});
