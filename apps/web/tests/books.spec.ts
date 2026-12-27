import { expect, test } from "@playwright/test";

test.use({ launchOptions: { executablePath: process.env.LABTRACK_CHROMIUM } });

test("著作台账使用带 Toolbar 的 DataList 展示专著与教材，支持搜索、类型筛选与分页", async ({ context, page }) => {
  const origin = process.env.LABTRACK_PUBLIC_URL!;
  await context.addCookies([{ name: "labtrack_session", value: process.env.LABTRACK_BROWSER_SESSION!, url: origin }]);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(new URL("/books", origin).href);

  await expect(page.getByRole("heading", { name: "著作台账", exact: true })).toBeVisible();
  await expect(page.locator("table")).toHaveCount(0);

  const toolbar = page.getByRole("group", { name: "著作台账操作" });
  const search = toolbar.getByRole("textbox", { name: "搜索题名或出版社" });
  const kindFilter = toolbar.getByRole("combobox", { name: "著作类型" });
  const pagination = page.getByRole("navigation", { name: "分页" });
  const rows = page.getByRole("link", { name: /^Ledger book / });
  const nextPage = pagination.getByRole("button", { name: "下一页" });

  await expect(rows).toHaveCount(10);

  const firstRow = page.getByRole("listitem").filter({
    has: page.getByRole("link", { name: "Ledger book 11", exact: true }),
  });
  await expect(firstRow.getByText("教材", { exact: true })).toBeVisible();
  await expect(firstRow.getByText("张导师、测试学生", { exact: true })).toBeVisible();
  await expect(firstRow.getByText("高等教育出版社", { exact: true })).toBeVisible();
  await expect(firstRow.locator("time")).toHaveAttribute("datetime", "2026-12");

  const monographRow = page.getByRole("listitem").filter({
    has: page.getByRole("link", { name: "Ledger book 02", exact: true }),
  });
  await expect(monographRow.getByText("专著", { exact: true })).toBeVisible();
  await expect(monographRow.getByText("科学出版社", { exact: true })).toBeVisible();

  await nextPage.click();
  await expect(rows).toHaveCount(2);
  const noMonthRow = page.getByRole("listitem").filter({
    has: page.getByRole("link", { name: "Ledger book 12", exact: true }),
  });
  await expect(noMonthRow.getByText("专著", { exact: true })).toBeVisible();
  await expect(noMonthRow.locator("time")).toHaveCount(0);

  await search.fill(" ledger BOOK 02 ");
  await expect(rows).toHaveText(["Ledger book 02"]);
  await expect(pagination).toContainText("1 / 1");

  await search.fill("高等教育出版社");
  await expect(rows).toHaveCount(6);

  await search.fill("没有对应著作");
  await expect(page.getByText("没有符合筛选条件的著作")).toBeVisible();

  await toolbar.getByRole("button", { name: "清除内容" }).click();
  await expect(rows).toHaveCount(10);

  await nextPage.click();
  await kindFilter.click();
  await expect(page.getByRole("option", { name: "专著", exact: true })).toBeVisible();
  await expect(page.getByRole("option", { name: "教材", exact: true })).toBeVisible();
  await expect(page.getByRole("option", { name: "著作", exact: true })).toHaveCount(0);
  await page.getByRole("option", { name: "专著", exact: true }).click();
  await expect(rows).toHaveCount(6);
  await expect(pagination).toContainText("1 / 1");
  await expect(page.getByRole("link", { name: "Ledger book 11", exact: true })).toHaveCount(0);

  await kindFilter.click();
  await page.getByRole("option", { name: "教材", exact: true }).click();
  await expect(rows).toHaveCount(6);
  await expect(page.getByRole("link", { name: "Ledger book 11", exact: true })).toBeVisible();

  await kindFilter.hover();
  await kindFilter.locator("..").getByRole("button", { name: "清除选择" }).click();
  await expect(rows).toHaveCount(10);

  await search.fill("Ledger book");
  await expect.poll(() => new URL(page.url()).searchParams.get("q")).toBe("Ledger book");
  await nextPage.click();
  await expect(pagination).toContainText("2 / 2");
  const filteredLedger = page.url();
  await rows.first().click();
  await expect(page).toHaveURL(/\/books\/[\w-]+$/);
  await page.goBack();
  await expect(page).toHaveURL(filteredLedger);
  await expect(search).toHaveValue("Ledger book");
  await expect(pagination).toContainText("2 / 2");
});

test("管理员可在工具栏登记并编辑专著与教材，普通学生仅可查阅", async ({ context, page }) => {
  const origin = process.env.LABTRACK_PUBLIC_URL!;
  await context.addCookies([{ name: "labtrack_session", value: process.env.LABTRACK_BROWSER_SESSION!, url: origin }]);
  await page.goto(new URL("/books", origin).href);

  const toolbar = page.getByRole("group", { name: "著作台账操作" });
  await toolbar.getByRole("button", { name: "登记著作", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "登记著作" });
  await expect(dialog).toBeVisible();

  await dialog.getByRole("combobox", { name: "类型" }).click();
  await expect(page.getByRole("option", { name: "专著", exact: true })).toBeVisible();
  await expect(page.getByRole("option", { name: "教材", exact: true })).toBeVisible();
  await expect(page.getByRole("option", { name: "著作", exact: true })).toHaveCount(0);
  await page.getByRole("option", { name: "专著", exact: true }).click();

  await dialog.getByRole("textbox", { name: "题名" }).fill("现代自然语言处理专著");
  await dialog.getByRole("textbox", { name: "出版社" }).fill("清华大学出版社");
  await dialog.getByLabel("出版年月").fill("2026-12");
  await dialog.getByRole("textbox", { name: "ISBN" }).fill("978-0-306-40615-7");
  await dialog.getByRole("combobox", { name: "添加作者" }).click();
  await page.getByRole("option", { name: /张导师/ }).click();
  await dialog.getByRole("button", { name: "保存", exact: true }).click();

  await expect(page).toHaveURL(/\/books\/[\w-]+$/);
  await expect(page.getByRole("heading", { name: "现代自然语言处理专著", exact: true })).toBeVisible();
  await expect(page.getByText("专著", { exact: true })).toBeVisible();
  await expect(page.getByText("978-0-306-40615-7", { exact: true })).toBeVisible();

  await page.getByRole("button", { name: "编辑著作", exact: true }).click();
  const editDialog = page.getByRole("dialog", { name: "编辑著作" });
  await expect(editDialog).toBeVisible();
  const isbn = editDialog.getByRole("textbox", { name: "ISBN" });
  await expect(isbn).toHaveValue("978-0-306-40615-7");
  await isbn.fill("0-306-40615-2");
  await editDialog.getByRole("combobox", { name: "类型" }).click();
  await page.getByRole("option", { name: "教材", exact: true }).click();
  await editDialog.getByRole("button", { name: "保存", exact: true }).click();
  await expect(editDialog).toHaveCount(0);
  await expect(page.getByText("教材", { exact: true })).toBeVisible();
  await expect(page.getByText("0-306-40615-2", { exact: true })).toBeVisible();

  await page.getByRole("button", { name: "编辑著作", exact: true }).click();
  await isbn.clear();
  await editDialog.getByRole("button", { name: "保存", exact: true }).click();
  await expect(editDialog).toHaveCount(0);
  await expect(page.getByText("0-306-40615-2", { exact: true })).toHaveCount(0);

  await context.clearCookies();
  await context.addCookies([{ name: "labtrack_session", value: process.env.LABTRACK_STUDENT_SESSION!, url: origin }]);
  await page.goto(new URL("/books", origin).href);
  const studentToolbar = page.getByRole("group", { name: "著作台账操作" });
  await expect(studentToolbar.getByRole("button", { name: "登记著作" })).toHaveCount(0);
  await studentToolbar.getByRole("textbox", { name: "搜索题名或出版社" }).fill("现代自然语言处理专著");
  await expect(page.getByRole("link", { name: "现代自然语言处理专著", exact: true })).toBeVisible();
  await page.getByRole("link", { name: "现代自然语言处理专著", exact: true }).click();
  await expect(page).toHaveURL(/\/books\/[\w-]+$/);
  await expect(page.getByRole("heading", { name: "现代自然语言处理专著", exact: true })).toBeVisible();
  await expect(page.getByText("教材", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "编辑著作" })).toHaveCount(0);

  await page.goto(new URL("/books", origin).href);
  await page.route((url) => url.pathname === "/api/books" && url.searchParams.get("q") === "offline", (route) => route.abort("failed"));
  await studentToolbar.getByRole("textbox", { name: "搜索题名或出版社" }).fill("offline");
  await expect(page.getByText("无法读取著作")).toBeVisible();
  await studentToolbar.getByRole("button", { name: "清除内容" }).click();
  await expect(page.getByRole("link", { name: "现代自然语言处理专著", exact: true })).toBeVisible();
  await expect(page.getByRole("link", { name: /^Ledger book / })).toHaveCount(9);

  await page.goto(new URL("/profile", origin).href);
  const authoredRow = page.locator("tr", { hasText: "Ledger book 02" });
  await expect(authoredRow).toContainText("专著");
  await expect(authoredRow).not.toContainText("著作");
});

test("成果台账从已失效的页码返回最后一页并保留筛选", async ({ context, page }) => {
  const origin = process.env.LABTRACK_PUBLIC_URL!;
  await context.addCookies([{ name: "labtrack_session", value: process.env.LABTRACK_BROWSER_SESSION!, url: origin }]);
  await page.setViewportSize({ width: 390, height: 844 });
  for (const [path, title] of [["books", "Ledger book 11"], ["publications", "Ledger paper 11"], ["projects", "Ledger project 11"]]) {
    const url = new URL("/" + path, origin);
    url.searchParams.set("q", title);
    url.searchParams.set("page", "2");
    await page.goto(url.href);
    await expect(page.getByRole("link", { name: title, exact: true })).toBeVisible();
    await expect(page).toHaveURL((current) => current.searchParams.get("q") === title && !current.searchParams.has("page"));
  }
});
