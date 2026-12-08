import { expect, test } from "@playwright/test";

test.use({ launchOptions: { executablePath: process.env.LABTRACK_CHROMIUM } });

test("学生名册仅显示学生、固定展示 5 列并支持实时搜索过滤（无筛选按钮和显示列控制）", async ({ context, page }) => {
  const origin = process.env.LABTRACK_PUBLIC_URL!;
  await context.addCookies([{ name: "labtrack_session", value: process.env.LABTRACK_STUDENT_SESSION!, url: origin }]);
  await page.goto(new URL("/students", origin).href);

  const table = page.getByRole("table");
  const rows = table.getByRole("row").filter({ has: page.getByRole("cell") });
  const pagination = page.getByRole("navigation", { name: "分页" });
  const toolbar = page.getByRole("group", { name: "学生筛选" });
  const search = toolbar.getByRole("textbox", { name: "按姓名筛选" });
  const advisor = toolbar.getByRole("combobox", { name: "导师", exact: true });
  const direction = toolbar.getByRole("combobox", { name: "研究方向", exact: true });
  const degree = toolbar.getByRole("combobox", { name: "学位", exact: true });

  await expect(pagination).toContainText("共 13 条");
  await expect(advisor).toHaveText("导师");
  await expect(direction).toHaveValue("");
  await expect(direction).toHaveAttribute("placeholder", "研究方向");
  await expect(degree).toHaveText("学位");
  await expect(rows).toHaveCount(10);
  await expect(table.getByRole("columnheader")).toHaveText(["姓名", "导师", "研究方向", "学位", "入学年份"]);
  await expect(toolbar.getByRole("button", { name: "筛选" })).toHaveCount(0);
  await expect(toolbar.getByRole("button", { name: "显示列" })).toHaveCount(0);
  await expect(toolbar.getByRole("button", { name: "重置" })).toHaveCount(0);
  await expect(table.getByText("毕业学生")).toHaveCount(0);
  await expect(table.getByText("Roster member 01")).toHaveCount(0);
  await expect(table.getByText("硕士", { exact: true })).toHaveCount(0);

  const firstRow = rows.filter({ has: page.getByRole("link", { name: "在读学生 01" }) });
  await expect(firstRow).toContainText("张导师");
  await expect(firstRow).toContainText("人工智能");
  await expect(firstRow).toContainText("专硕");
  await expect(firstRow).toContainText("2025");
  await expect(firstRow).not.toContainText("2025-09");

  const secondRow = rows.filter({ has: page.getByRole("link", { name: "在读学生 02" }) });
  await expect(secondRow).toContainText("学硕");

  await degree.click();
  await page.getByRole("option", { name: "专硕", exact: true }).click();
  await expect(pagination).toContainText("共 6 条");

  await expect(advisor).toHaveAttribute("type", "button");
  await advisor.click();
  const otherAdvisor = page.getByRole("option", { name: /^Roster member 22/ });
  await expect(otherAdvisor).toHaveText("Roster member 22");
  await otherAdvisor.click();
  await expect(advisor).toHaveText("Roster member 22");
  await expect(table.getByText("没有符合筛选条件的学生")).toBeVisible();
  await advisor.hover();
  await advisor.locator("..").getByRole("button", { name: "清除选择" }).click();
  await expect(advisor).toHaveText("导师");
  await expect(pagination).toContainText("共 6 条");
  await expect(degree).toHaveText("专硕");

  const openDirection = toolbar.getByRole("button", { name: "展开选项" });
  await openDirection.click();
  await page.getByRole("option", { name: "人工智能", exact: true }).click();
  await expect(pagination).toContainText("共 5 条");
  await direction.hover();
  await direction.locator("../..").getByRole("button", { name: "清除选择" }).click();
  await expect(direction).toHaveValue("");
  await expect(pagination).toContainText("共 6 条");
  await expect(degree).toHaveText("专硕");

  await openDirection.click();
  await page.getByRole("option", { name: "人工智能", exact: true }).click();
  await expect(pagination).toContainText("共 5 条");
  await degree.hover();
  await degree.locator("..").getByRole("button", { name: "清除选择" }).click();
  await expect(degree).toHaveText("学位");
  await expect(pagination).toContainText("共 12 条");
  await expect(direction).toHaveValue("人工智能");
  await direction.hover();
  await direction.locator("../..").getByRole("button", { name: "清除选择" }).click();
  await expect(pagination).toContainText("共 13 条");
  await expect(toolbar.getByRole("button", { name: "重置" })).toHaveCount(0);

  await pagination.getByRole("button", { name: "下一页" }).click();
  await expect(pagination.getByRole("button", { name: "第2页" })).toHaveAttribute("aria-current", "page");

  await toolbar.getByRole("combobox", { name: "在读状态" }).click();
  await page.getByRole("option", { name: "已毕业 / 离组", exact: true }).click();
  await expect(pagination).toContainText("共 1 条");
  await expect(pagination.getByRole("button", { name: "第1页" })).toHaveAttribute("aria-current", "page");
  await expect(table.getByRole("link", { name: "毕业学生" })).toBeVisible();
  await expect(rows.first()).toContainText("专硕");
  await expect(rows.first()).toContainText("2023");

  await toolbar.getByRole("button", { name: "重置", exact: true }).click();
  await expect(pagination).toContainText("共 13 条");
  await expect(rows).toHaveCount(10);
  await expect(toolbar.getByRole("button", { name: "重置" })).toHaveCount(0);

  await pagination.getByRole("button", { name: "下一页" }).click();
  await expect(pagination.getByRole("button", { name: "第2页" })).toHaveAttribute("aria-current", "page");

  await search.fill("测试学生");
  await expect(pagination).toContainText("共 1 条");
  await expect(pagination.getByRole("button", { name: "第1页" })).toHaveAttribute("aria-current", "page");
  await expect(table.getByRole("link", { name: "测试学生" })).toBeVisible();
  await expect(table.getByRole("columnheader")).toHaveText(["姓名", "导师", "研究方向", "学位", "入学年份"]);
  await expect(table.getByRole("columnheader", { name: "登录邮箱" })).toHaveCount(0);
  await expect(table.getByRole("columnheader", { name: "账号与角色" })).toHaveCount(0);

  await search.fill("不存在的学生");
  await expect(table.getByText("没有符合筛选条件的学生")).toBeVisible();

  await toolbar.getByRole("button", { name: "清除内容" }).click();
  await expect(pagination).toContainText("共 13 条");
  await expect(rows).toHaveCount(10);
  await expect(toolbar.getByRole("button", { name: "重置" })).toHaveCount(0);
});

for (const [viewer, session] of [
  ["学生", process.env.LABTRACK_STUDENT_SESSION!],
  ["管理员", process.env.LABTRACK_BROWSER_SESSION!],
]) {
  test(`${viewer}在学生名册姓名左侧看到肖像，悬停只显示公开资料`, async ({ context, page, request }) => {
    const origin = process.env.LABTRACK_PUBLIC_URL!;
    await context.addCookies([{ name: "labtrack_session", value: session, url: origin }]);
    await page.goto(new URL("/students", origin).href);

    const table = page.getByRole("table");
    const search = page.getByRole("textbox", { name: "按姓名筛选" });
    await search.fill("测试学生");
    const studentName = page.getByRole("link", { name: "测试学生", exact: true });
    const nameCell = table.getByRole("cell").filter({ has: studentName });
    const portrait = nameCell.locator("img");
    await expect(portrait).toHaveJSProperty("naturalWidth", 1);
    const portraitPath = (await portrait.getAttribute("src"))!;
    expect(portraitPath).toMatch(/^\/api\/files\//);
    expect((await request.get(new URL(portraitPath, origin).href)).status()).toBe(401);
    const portraitBox = (await portrait.boundingBox())!;
    const nameBox = (await studentName.boundingBox())!;
    expect(portraitBox.x + portraitBox.width).toBeLessThan(nameBox.x);

    const card = page.getByRole("group", { name: "测试学生的资料", exact: true });
    await portrait.hover();
    await expect(card).toBeHidden();
    await studentName.hover();
    await expect(card).toBeVisible();
    await expect(card.getByText("Student Test", { exact: true })).toBeVisible();
    await expect(card.getByRole("term")).toHaveText(["在读状态", "指导教师", "研究方向", "学位", "入学"]);
    await expect(card.getByRole("definition")).toHaveText(["在读", "张导师", "人工智能", "学硕", "2026-09"]);
    await expect(card).not.toContainText(/S2026001|13800001234|示例街道|student-route@example/);
    await search.hover();
    await expect(card).toBeHidden();

    await studentName.focus();
    await expect(card).toBeVisible();
    await page.keyboard.press("Tab");
    await expect(card.getByRole("link", { name: "人工智能" })).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(card).toBeHidden();
    await expect(studentName).toBeFocused();
    await studentName.click();
    await expect(page).toHaveURL(new URL(`/people/${process.env.LABTRACK_STUDENT_PERSON_ID}`, origin).href);
    const detailPortrait = page.getByRole("img", { name: "测试学生的肖像" });
    await expect(detailPortrait).toHaveAttribute("src", portraitPath);
    await expect(detailPortrait).toHaveJSProperty("naturalWidth", 1);

    await page.goto(new URL("/students", origin).href);
    await page.getByRole("combobox", { name: "在读状态" }).click();
    await page.getByRole("option", { name: "已毕业 / 离组", exact: true }).click();
    const graduateName = page.getByRole("link", { name: "毕业学生", exact: true });
    const graduateNameCell = table.getByRole("cell").filter({ has: graduateName });
    await expect(graduateNameCell.getByText("毕业", { exact: true })).toBeVisible();
    await expect(graduateNameCell.locator("img")).toHaveCount(0);
    await graduateName.hover();
    const graduateCard = page.getByRole("group", { name: "毕业学生的资料" });
    await expect(graduateCard.getByRole("definition")).toHaveText(["已毕业 / 离组", "张导师", "人工智能", "专硕", "2023-09"]);
  });
}

test("系统管理中的用户管理实时筛选完整结果，再按所选页容量分页", async ({ context, page }) => {
  const origin = process.env.LABTRACK_PUBLIC_URL!;
  await context.addCookies([{ name: "labtrack_session", value: process.env.LABTRACK_BROWSER_SESSION!, url: origin }]);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(new URL("/people", origin).href);

  const table = page.getByRole("table");
  const rows = table.getByRole("row").filter({ has: page.getByRole("cell") });
  const pagination = page.getByRole("navigation", { name: "分页" });
  const toolbar = page.getByRole("group", { name: "用户筛选" });
  const search = toolbar.getByRole("textbox", { name: "按姓名筛选" });
  const kind = toolbar.getByRole("combobox", { name: "类别" });

  await expect(toolbar.getByRole("combobox")).toHaveCount(1);
  await expect(kind).toBeVisible();
  await expect(pagination).toContainText("共 38 条");
  await expect(rows).toHaveCount(10);
  const nextPage = pagination.getByRole("button", { name: "下一页" });
  await nextPage.click();
  await expect(pagination).toContainText("2 / 4");
  await expect(rows).toHaveCount(10);

  const isFilteredRequest = (url: URL) => url.pathname === "/api/people" && url.searchParams.get("name") === "Roster member";
  let release!: () => void;
  const pending = new Promise<void>((resolve) => { release = resolve; });
  await page.route(isFilteredRequest, async (route) => {
    await pending;
    await route.continue();
  }, { times: 1 });
  try {
    await search.fill("  Roster member  ");
    await expect(table.getByRole("link")).toHaveCount(0);
  } finally {
    release();
  }
  await expect(pagination).toContainText("共 22 条");
  await expect(pagination).toContainText("1 / 3");
  await expect(toolbar.getByRole("button", { name: "筛选", exact: true })).toHaveCount(0);

  await nextPage.click();
  await expect(pagination).toContainText("2 / 3");
  await search.fill("Roster member");
  await expect(pagination).toContainText("2 / 3");
  await search.fill("  Roster member  ");

  await kind.click();
  await page.getByRole("option", { name: "专职人员", exact: true }).click();
  await expect(pagination).toContainText("共 21 条");
  await expect(pagination).toContainText("1 / 3");
  await expect(rows).toHaveCount(10);
  await expect(table.getByRole("link", { name: "Roster member 01" })).toBeVisible();

  await nextPage.click();
  await expect(pagination).toContainText("2 / 3");
  await nextPage.click();
  await expect(pagination).toContainText("3 / 3");
  await expect(rows).toHaveCount(1);
  await expect(table.getByRole("link", { name: "Roster member 21" })).toBeVisible();

  await kind.hover();
  await toolbar.getByRole("button", { name: "清除选择" }).click();
  await expect(pagination).toContainText("共 22 条");
  await expect(pagination).toContainText("1 / 3");
  await expect(search).toHaveValue("  Roster member  ");

  const reset = toolbar.getByRole("button", { name: "重置" });
  await reset.click();
  await expect(pagination).toContainText("共 38 条");
  await expect(pagination).toContainText("1 / 4");
  await expect(rows).toHaveCount(10);
  await expect(search).toHaveValue("");

  await pagination.getByRole("combobox", { name: "每页条数" }).click();
  await page.getByRole("option", { name: "20 条/页", exact: true }).click();
  await expect(rows).toHaveCount(20);

  await kind.click();
  await page.getByRole("option", { name: "专职人员", exact: true }).click();
  await expect(pagination).toContainText("共 22 条");
  await expect(rows).toHaveCount(20);
  await search.fill("没有匹配的成员");
  await expect(table.getByText("没有符合筛选条件的成员")).toBeVisible();
  await toolbar.getByRole("button", { name: "清除内容" }).click();
  await expect(pagination).toContainText("共 22 条");
  await expect(kind).toHaveText("专职人员");
  await expect(rows).toHaveCount(20);
  await reset.click();
  await expect(pagination).toContainText("共 38 条");
  await expect(rows).toHaveCount(20);
  await expect(kind).toHaveText("类别");
});

test("用户管理悬停姓名显示人员资料与头像", async ({ context, page }) => {
  const origin = process.env.LABTRACK_PUBLIC_URL!;
  await context.addCookies([{ name: "labtrack_session", value: process.env.LABTRACK_BROWSER_SESSION!, url: origin }]);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(new URL("/people", origin).href);

  const search = page.getByRole("textbox", { name: "按姓名筛选" });
  await search.fill("测试学生");
  await search.press("Enter");

  const table = page.getByRole("table");
  await expect(table.getByRole("columnheader")).toHaveText(["姓名", "类别", "状态", "登录邮箱", "账号与角色", "操作"]);
  const studentName = page.getByRole("link", { name: "测试学生", exact: true });
  const nameCell = table.getByRole("cell").filter({ has: studentName });
  await expect(nameCell).toHaveText("测试学生");
  await expect(nameCell.getByRole("link")).toHaveAttribute("href", `/people/${process.env.LABTRACK_STUDENT_PERSON_ID}`);
  await expect(table.getByRole("button", { name: "账号管理" })).toBeVisible();

  const card = page.getByRole("group", { name: "测试学生的资料", exact: true });
  await expect(card).toBeHidden();
  await studentName.hover();
  await expect(card).toBeInViewport({ ratio: 1 });
  await expect(nameCell.getByRole("button")).toHaveCount(0);
  await expect(card.getByRole("term")).toHaveText(["指导教师", "研究方向", "学位", "入学", "学号", "手机号", "家庭住址"]);
  await expect(card.getByRole("definition")).toHaveText([
    "张导师", "人工智能", "学硕", "2026-09", "S2026001", "13800001234", "示例街道 88 号",
  ]);
  const portrait = card.getByRole("img", { name: "测试学生的头像" });
  await expect(portrait).toHaveJSProperty("naturalWidth", 1);
  const directionLink = card.getByRole("link", { name: "人工智能" });
  await expect(directionLink).toHaveAttribute("href", /\/directions\//);
  await directionLink.hover();
  await expect(card).toBeVisible();
  await search.hover();
  await expect(card).toBeHidden();

  await studentName.focus();
  await expect(card).toBeVisible();
  await page.keyboard.press("Tab");
  await expect(directionLink).toBeFocused();
  await page.keyboard.press("Shift+Tab");
  await expect(studentName).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(directionLink).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(table.getByRole("button", { name: "账号管理" })).toBeFocused();
  await expect(card).toBeHidden();

  await studentName.focus();
  await expect(card).toBeVisible();
  await page.keyboard.press("Tab");
  await expect(directionLink).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(card).toBeHidden();
  await expect(studentName).toBeFocused();
  await studentName.click();
  await expect(page).toHaveURL(new URL(`/people/${process.env.LABTRACK_STUDENT_PERSON_ID}`, origin).href);

  await page.goto(new URL("/people", origin).href);
  await search.fill("Roster member 01");
  await search.press("Enter");
  await table.getByRole("link", { name: "Roster member 01", exact: true }).hover();
  const staffCard = page.getByRole("group", { name: "Roster member 01的资料", exact: true });
  await expect(staffCard.getByRole("definition")).toHaveText(["—", "—", "—", "—", "—", "—", "—"]);
  await expect(staffCard.getByText("RO", { exact: true })).toBeVisible();
});
