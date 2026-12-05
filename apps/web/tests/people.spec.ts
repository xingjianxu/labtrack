import { expect, test } from "@playwright/test";

test.use({ launchOptions: { executablePath: process.env.LABTRACK_CHROMIUM } });

test("成员名册先筛选完整结果，再按所选页容量分页", async ({ context, page }) => {
  const origin = process.env.LABTRACK_PUBLIC_URL!;
  await context.addCookies([{ name: "labtrack_session", value: process.env.LABTRACK_BROWSER_SESSION!, url: origin }]);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(new URL("/people", origin).href);

  const table = page.getByRole("table");
  const rows = table.getByRole("row").filter({ has: page.getByRole("cell") });
  const pagination = page.getByRole("navigation", { name: "分页" });
  const toolbar = page.getByRole("group", { name: "成员筛选" });
  const search = toolbar.getByRole("textbox", { name: "按姓名筛选" });

  await expect(rows).toHaveCount(10);
  await pagination.getByRole("button", { name: "下一页" }).click();
  await expect(pagination.getByRole("button", { name: "第2页" })).toHaveAttribute("aria-current", "page");
  await expect(rows).toHaveCount(10);

  await search.fill("  Roster member  ");
  await toolbar.getByRole("combobox", { name: "类别" }).click();
  await page.getByRole("option", { name: "专职人员", exact: true }).click();
  const isFilteredRequest = (url: URL) => url.pathname === "/api/people" && url.searchParams.get("name") === "Roster member";
  let release!: () => void;
  const pending = new Promise<void>((resolve) => { release = resolve; });
  await page.route(isFilteredRequest, async (route) => {
    await pending;
    await route.continue();
  }, { times: 1 });
  try {
    await search.press("Enter");
    await expect(table.getByRole("link")).toHaveCount(0);
  } finally {
    release();
  }
  await expect(pagination).toContainText("共 21 条");
  await expect(pagination.getByRole("button", { name: "第1页" })).toHaveAttribute("aria-current", "page");
  await expect(rows).toHaveCount(10);
  await expect(table.getByRole("link", { name: "Roster member 01" })).toBeVisible();

  await pagination.getByRole("button", { name: "第3页" }).click();
  await expect(rows).toHaveCount(1);
  await expect(table.getByRole("link", { name: "Roster member 21" })).toBeVisible();

  const reset = toolbar.getByRole("button", { name: "重置" });
  await reset.click();
  await expect(pagination).toContainText("共 24 条");
  await expect(pagination.getByRole("button", { name: "第1页" })).toHaveAttribute("aria-current", "page");
  await expect(rows).toHaveCount(10);
  await expect(search).toHaveValue("");

  await pagination.getByRole("combobox", { name: "每页条数" }).click();
  await page.getByRole("option", { name: "20 条/页", exact: true }).click();
  await expect(rows).toHaveCount(20);

  await search.fill("没有匹配的成员");
  await toolbar.getByRole("button", { name: "筛选", exact: true }).click();
  await expect(table.getByText("没有符合筛选条件的成员")).toBeVisible();
  await reset.click();
  await expect(pagination).toContainText("共 24 条");
  await expect(rows).toHaveCount(20);
});

test("成员名册按当前查看者权限展示私密字段和账号操作", async ({ context, page }) => {
  const origin = process.env.LABTRACK_PUBLIC_URL!;
  await context.addCookies([{ name: "labtrack_session", value: process.env.LABTRACK_STUDENT_SESSION!, url: origin }]);
  await page.goto(new URL("/people", origin).href);

  const table = page.getByRole("table");
  const search = page.getByRole("textbox", { name: "按姓名筛选" });
  await search.fill("测试学生");
  await search.press("Enter");
  await expect(table.getByRole("link", { name: "测试学生" })).toBeVisible();
  await expect(table.getByRole("columnheader", { name: "登录邮箱" })).toBeVisible();
  await expect(table.getByText("student-route@example.test")).toBeVisible();
  await expect(table.getByRole("columnheader", { name: "账号与角色" })).toHaveCount(0);
  await expect(table.getByRole("button", { name: "账号管理" })).toHaveCount(0);

  await search.fill("管理员");
  await search.press("Enter");
  await expect(table.getByRole("link", { name: "管理员" })).toBeVisible();
  await expect(table.getByRole("columnheader", { name: "登录邮箱" })).toHaveCount(0);
  await expect(table.getByText("admin@example.test")).toHaveCount(0);
});
