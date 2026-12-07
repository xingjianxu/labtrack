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

  await expect(rows).toHaveCount(10);
  await expect(rows.first()).toHaveText("Ledger paper 11");
  const acceptedPaper = page.getByRole("listitem").filter({
    has: page.getByRole("link", { name: "Ledger paper 01", exact: true }),
  });
  const byline = acceptedPaper.getByRole("list");
  await expect(byline).toHaveText("测试学生、张导师*·BJT·2026-01");
  await expect(byline.getByRole("listitem")).toHaveCount(3);
  await expect(byline.getByText("BJT", { exact: true })).toHaveCSS("font-variant-caps", "normal");
  await expect(byline.locator("time")).toHaveAttribute("datetime", "2026-01");
  await expect(byline.locator("sup")).toHaveText(["*"]);
  await expect(byline.getByRole("img", { name: "通讯作者" })).toBeVisible();
  await expect(acceptedPaper.getByText("已录用", { exact: true })).toBeVisible();
  const fallback = page.getByRole("listitem").filter({
    has: page.getByRole("link", { name: "Ledger paper 02", exact: true }),
  }).getByRole("list");
  await expect(fallback).toHaveText("测试学生、张导师*·JOURNAL OF BROWSER TESTS·2026-01");
  await expect(fallback.getByText("JOURNAL OF BROWSER TESTS", { exact: true })).toHaveCSS("font-variant-caps", "normal");
  expect(await fallback.evaluate((list) => {
    const bounds = list.getBoundingClientRect();
    const items = Array.from(list.children, (item) => item.getBoundingClientRect());
    return items.every((item) => item.left >= bounds.left && item.right <= bounds.right)
      && items[2].top >= items[0].bottom;
  })).toBe(true);

  await nextPage.click();
  await expect(rows).toHaveText(["Ledger paper 10", "Ledger paper 12"]);
  await search.fill(" ledger PAPER 01 ");
  await expect(rows).toHaveText(["Ledger paper 01"]);
  await expect(pagination).toContainText("1 / 1");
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
  await expect(pagination).toContainText("1 / 7");
  await rows.first().click();
  await expect(page).toHaveURL(/\/publications\/[\w-]+$/);
  await expect(page.getByRole("heading", { name: "Ledger paper 11" })).toBeVisible();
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

test("窄屏的分页控件在容器内采用紧凑页码布局", async ({ context, page }) => {
  const origin = process.env.LABTRACK_PUBLIC_URL!;
  await context.addCookies([{ name: "labtrack_session", value: process.env.LABTRACK_BROWSER_SESSION!, url: origin }]);
  await page.setViewportSize({ width: 320, height: 844 });
  await page.goto(new URL("/publications", origin).href);

  const pagination = page.getByRole("navigation", { name: "分页" });
  const nextPage = pagination.getByRole("button", { name: "下一页" });
  const count = pagination.getByText("1 / 7", { exact: true });
  await expect(count).toBeVisible();
  await expect(pagination.getByRole("button", { name: "第7页" })).toBeHidden();
  expect(await pagination.evaluate((nav) => {
    const bounds = nav.getBoundingClientRect();
    const visibleButtons = Array.from(nav.querySelectorAll("button")).filter((button) => {
      const style = window.getComputedStyle(button);
      const rect = button.getBoundingClientRect();
      return style.display !== "none" && style.visibility !== "hidden" && rect.width > 0 && rect.height > 0;
    });
    const indicator = nav.querySelector(".mt-pagination-count-responsive")?.getBoundingClientRect();
    return visibleButtons.length === 2 && indicator != null
      && indicator.left >= bounds.left && indicator.right <= bounds.right
      && visibleButtons.every((button) => {
        const control = button.getBoundingClientRect();
        return control.left >= bounds.left && control.right <= bounds.right;
      });
  })).toBe(true);

  await nextPage.click();
  await expect(pagination.getByText("2 / 7", { exact: true })).toBeVisible();
  await expect(page.getByRole("link", { name: "Ledger paper 10" })).toBeVisible();
});
