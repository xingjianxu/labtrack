import { expect, test } from "@playwright/test";

test.use({ launchOptions: { executablePath: process.env.LABTRACK_CHROMIUM } });

test("论文台账先搜索当前范围的完整结果，再分页展示", async ({ context, page }) => {
  const origin = process.env.LABTRACK_PUBLIC_URL!;
  await context.addCookies([{ name: "labtrack_session", value: process.env.LABTRACK_BROWSER_SESSION!, url: origin }]);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(new URL("/publications", origin).href);

  const toolbar = page.getByRole("group", { name: "论文台账操作" });
  const search = toolbar.getByRole("textbox", { name: "搜索论文名称" });
  const scope = toolbar.getByRole("combobox", { name: "论文范围" });
  const pagination = page.getByRole("navigation", { name: "分页" });
  const rows = page.getByRole("link", { name: /^Ledger paper / });
  const nextPage = pagination.getByRole("button", { name: "下一页" });
  const pageOne = pagination.getByRole("button", { name: "第1页" });

  await expect(rows).toHaveCount(10);
  const firstRow = page.getByRole("listitem").filter({
    has: page.getByRole("link", { name: "Ledger paper 01", exact: true }),
  });
  const byline = firstRow.getByRole("list");
  await expect(byline).toHaveText("测试学生、张导师*·BJT·发表时间 2026-01");
  await expect(byline.getByRole("listitem")).toHaveCount(3);
  await expect(byline.getByText("BJT", { exact: true })).toHaveCSS("font-variant-caps", "all-small-caps");
  await expect(byline.locator("time")).toHaveAttribute("datetime", "2026-01");
  await expect(byline.locator("sup")).toHaveText(["*"]);
  await expect(byline.getByRole("img", { name: "通讯作者" })).toBeVisible();
  await expect(firstRow.getByText("已录用", { exact: true })).toBeVisible();
  const fallback = page.getByRole("listitem").filter({
    has: page.getByRole("link", { name: "Ledger paper 02", exact: true }),
  }).getByRole("list");
  await expect(fallback).toHaveText("测试学生、张导师*·Journal of Browser Tests·发表时间 2026-01");
  await expect(fallback.getByText("Journal of Browser Tests", { exact: true })).toHaveCSS("font-variant-caps", "normal");
  expect(await fallback.evaluate((list) => {
    const bounds = list.getBoundingClientRect();
    const items = Array.from(list.children, (item) => item.getBoundingClientRect());
    return items.every((item) => item.left >= bounds.left && item.right <= bounds.right)
      && items[2].top >= items[0].bottom;
  })).toBe(true);

  await nextPage.click();
  await expect(rows).toHaveText(["Ledger paper 11", "Ledger paper 12"]);
  await search.fill(" ledger PAPER 01 ");
  await expect(rows).toHaveText(["Ledger paper 01"]);
  await expect(pageOne).toHaveAttribute("aria-current", "page");
  await search.fill("istanbul");
  await expect(page.getByRole("link", { name: "Pagination paper 53 İstanbul" })).toBeVisible();
  await search.fill("Σ");
  await expect(page.getByRole("link", { name: "Pagination paper 54 ΟΣ" })).toBeVisible();
  await search.fill("没有对应论文");
  await expect(page.getByText("没有符合搜索条件的论文")).toBeVisible();
  await toolbar.getByRole("button", { name: "清除内容" }).click();
  await expect(rows).toHaveCount(10);

  await nextPage.click();
  await scope.click();
  await page.getByRole("option", { name: "草稿", exact: true }).click();
  const advisorDraft = page.getByRole("listitem").filter({ hasText: "Ledger advisor draft" });
  const draftByline = advisorDraft.getByRole("list");
  await expect(draftByline).toHaveText("张导师*、测试学生*");
  await expect(draftByline.getByRole("listitem")).toHaveCount(1);
  await expect(draftByline.locator("sup")).toHaveText(["*", "*"]);
  await expect(rows).toHaveCount(0);
  await scope.click();
  await page.getByRole("option", { name: "已撤下", exact: true }).click();
  await expect(page.getByRole("link", { name: "Ledger withdrawn paper" })).toBeVisible();
  await scope.click();
  await page.getByRole("option", { name: "已录用与已发表", exact: true }).click();
  await expect(rows).toHaveCount(10);
  await expect(pageOne).toHaveAttribute("aria-current", "page");
  await rows.first().click();
  await expect(page).toHaveURL(/\/publications\/[\w-]+$/);
  await expect(page.getByRole("heading", { name: "Ledger paper 01" })).toBeVisible();
});

test("学生可打开论文登记表单并查看本人第一作者草稿", async ({ context, page }) => {
  const origin = process.env.LABTRACK_PUBLIC_URL!;
  await context.addCookies([{ name: "labtrack_session", value: process.env.LABTRACK_STUDENT_SESSION!, url: origin }]);
  await page.goto(new URL("/publications", origin).href);

  const toolbar = page.getByRole("group", { name: "论文台账操作" });
  await toolbar.getByRole("combobox", { name: "论文范围" }).click();
  await expect(page.getByRole("option", { name: "已撤下" })).toHaveCount(0);
  await page.getByRole("option", { name: "草稿", exact: true }).click();
  await expect(page.getByRole("link", { name: "Ledger student draft" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Ledger advisor draft" })).toHaveCount(0);

  await toolbar.getByRole("button", { name: "登记论文" }).click();
  await expect(page.getByRole("dialog", { name: "登记论文" })).toBeVisible();
});

test("窄屏的七个页码都留在分页区域内", async ({ context, page }) => {
  const origin = process.env.LABTRACK_PUBLIC_URL!;
  await context.addCookies([{ name: "labtrack_session", value: process.env.LABTRACK_BROWSER_SESSION!, url: origin }]);
  await page.setViewportSize({ width: 320, height: 844 });
  await page.goto(new URL("/publications", origin).href);

  const pagination = page.getByRole("navigation", { name: "分页" });
  const lastPage = pagination.getByRole("button", { name: "第7页" });
  await expect(lastPage).toBeVisible();
  expect(await pagination.evaluate((nav) => {
    const bounds = nav.getBoundingClientRect();
    return Array.from(nav.querySelectorAll("button")).every((button) => {
      const control = button.getBoundingClientRect();
      return control.left >= bounds.left && control.right <= bounds.right;
    });
  })).toBe(true);

  await lastPage.click();
  await expect(page.getByRole("link", { name: "Pagination paper 49" })).toBeVisible();
});
