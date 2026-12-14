import { expect, test } from "@playwright/test";

test.use({ launchOptions: { executablePath: process.env.LABTRACK_CHROMIUM } });

test("学生名册默认显示 15 条，下一页显示余下学生", async ({ context, page, request }) => {
  const origin = process.env.LABTRACK_PUBLIC_URL!;
  const peopleUrl = new URL("/api/people", origin);
  const headers = { Origin: new URL(origin).origin, Cookie: `labtrack_session=${process.env.LABTRACK_BROWSER_SESSION}` };
  const created: Array<{ id: string; version: number }> = [];
  try {
    for (const name of ["分页学生甲", "分页学生乙", "分页学生丙"]) {
      const response = await request.post(peopleUrl.href, { headers, data: { name, kind: "student" } });
      expect(response.status()).toBe(201);
      created.push(await response.json());
    }

    await context.addCookies([{ name: "labtrack_session", value: process.env.LABTRACK_STUDENT_SESSION!, url: origin }]);
    await page.goto(new URL("/students", origin).href);
    const rows = page.getByRole("table").getByRole("row").filter({ has: page.getByRole("cell") });
    const pagination = page.getByRole("navigation", { name: "分页" });
    const next = pagination.getByRole("button", { name: "下一页" });
    await expect(pagination).toContainText("共 16 条");
    await expect(rows).toHaveCount(15);
    await next.click();
    await expect(rows).toHaveCount(1);
    await expect(next).toBeDisabled();
  } finally {
    const removals = await Promise.all(created.map(({ id, version }) =>
      request.delete(`${peopleUrl.href}/${id}`, { headers, params: { version } }),
    ));
    expect(removals.map((response) => response.status())).toEqual(created.map(() => 204));
  }
});

test("学生名册仅显示学生、固定展示 5 列并支持实时搜索过滤（无筛选按钮和显示列控制）", async ({ context, page }) => {
  const origin = process.env.LABTRACK_PUBLIC_URL!;
  await context.addCookies([{ name: "labtrack_session", value: process.env.LABTRACK_STUDENT_SESSION!, url: origin }]);
  await page.goto(new URL("/students", origin).href);

  const table = page.getByRole("table");
  const rows = table.getByRole("row").filter({ has: page.getByRole("cell") });
  const pagination = page.getByRole("navigation", { name: "分页" });
  const pageSize = pagination.getByRole("combobox", { name: "每页条数" });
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
  await expect(pageSize).toHaveText("15 条/页");
  await expect(rows).toHaveCount(13);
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

  await pageSize.click();
  await expect(page.getByRole("option")).toHaveText(["10 条/页", "15 条/页", "20 条/页", "50 条/页", "100 条/页"]);
  await page.getByRole("option", { name: "10 条/页", exact: true }).click();
  await expect(rows).toHaveCount(10);
  await pagination.getByRole("button", { name: "下一页" }).click();
  await expect(rows).toHaveCount(3);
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

test("学生名册按入学年份排序并与工具栏其他条件组合筛选", async ({ context, page }) => {
  const origin = process.env.LABTRACK_PUBLIC_URL!;
  await context.addCookies([{ name: "labtrack_session", value: process.env.LABTRACK_STUDENT_SESSION!, url: origin }]);
  await page.goto(new URL("/students", origin).href);

  const table = page.getByRole("table");
  const rows = table.getByRole("row").filter({ has: page.getByRole("cell") });
  const names = rows.getByRole("link", { name: /^(测试学生|在读学生)/ });
  const yearHeading = table.getByRole("columnheader", { name: "入学年份", exact: true });
  const sortYear = yearHeading.getByRole("button");
  const pagination = page.getByRole("navigation", { name: "分页" });
  const firstPage = pagination.getByRole("button", { name: "第1页" });
  const nextPage = pagination.getByRole("button", { name: "下一页" });
  const toolbar = page.getByRole("group", { name: "学生筛选" });
  const year = toolbar.getByRole("combobox", { name: "入学年份", exact: true });
  const degree = toolbar.getByRole("combobox", { name: "学位", exact: true });
  const options = page.getByRole("option");
  const reset = toolbar.getByRole("button", { name: "重置", exact: true });

  await expect(yearHeading).toHaveAttribute("aria-sort", "descending");
  await expect(year).toHaveText("全部年份");
  await expect(pagination).toContainText("共 13 条");
  await pagination.getByRole("combobox", { name: "每页条数" }).click();
  await page.getByRole("option", { name: "10 条/页", exact: true }).click();
  await expect(names).toHaveText([
    "测试学生", "在读学生 02", "在读学生 04", "在读学生 01", "在读学生 03",
    "在读学生 05", "在读学生 06", "在读学生 08", "在读学生 10", "在读学生 07",
  ]);
  await nextPage.click();
  await expect(names).toHaveText(["在读学生 09", "在读学生 11", "在读学生 12"]);
  await expect(rows.last().getByRole("cell").last()).toHaveText("—");

  await sortYear.press("Enter");
  await expect(yearHeading).toHaveAttribute("aria-sort", "ascending");
  await expect(firstPage).toHaveAttribute("aria-current", "page");
  await expect(names).toHaveText([
    "在读学生 08", "在读学生 10", "在读学生 07", "在读学生 09", "在读学生 11",
    "在读学生 02", "在读学生 04", "在读学生 01", "在读学生 03", "在读学生 05",
  ]);
  await nextPage.click();
  await expect(names).toHaveText(["在读学生 06", "测试学生", "在读学生 12"]);
  await sortYear.click();
  await expect(yearHeading).toHaveAttribute("aria-sort", "descending");
  await expect(firstPage).toHaveAttribute("aria-current", "page");

  await nextPage.click();
  await year.click();
  await expect(options).toHaveText(["全部年份", "2026", "2025", "2024"]);
  await expect(options.first()).toHaveAttribute("aria-selected", "true");
  await page.getByRole("option", { name: "2025", exact: true }).click();
  await expect(firstPage).toHaveAttribute("aria-current", "page");
  await expect(pagination).toContainText("共 6 条");
  await expect(names).toHaveText([
    "在读学生 02", "在读学生 04", "在读学生 01", "在读学生 03", "在读学生 05", "在读学生 06",
  ]);

  await degree.click();
  await page.getByRole("option", { name: "专硕", exact: true }).click();
  await expect(names).toHaveText(["在读学生 01", "在读学生 03", "在读学生 05"]);
  await year.click();
  await page.getByRole("option", { name: "全部年份", exact: true }).click();
  await expect(degree).toHaveText("专硕");
  await expect(pagination).toContainText("共 6 条");

  await year.click();
  await page.getByRole("option", { name: "2024", exact: true }).click();
  await expect(names).toHaveText(["在读学生 07", "在读学生 09", "在读学生 11"]);
  await toolbar.getByRole("textbox", { name: "按姓名筛选" }).fill("测试学生");
  await expect(table.getByText("没有符合筛选条件的学生")).toBeVisible();
  await expect(year).toHaveText("2024");
  await reset.click();
  await expect(year).toHaveText("全部年份");
  await expect(pagination).toContainText("共 13 条");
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
    await expect(card.getByRole("img", { name: "测试学生的头像" })).toHaveJSProperty("naturalWidth", 1);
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
    await expect(graduateCard.getByText("毕业", { exact: true })).toBeVisible();
    await expect(graduateCard.getByRole("definition")).toHaveText(["已毕业 / 离组", "张导师", "人工智能", "专硕", "2023-09"]);
  });
}

test("全站学生姓名统一显示悬停资料卡与卡内头像，非学生不误弹", async ({ context, page }) => {
  const origin = process.env.LABTRACK_PUBLIC_URL!;
  const studentId = process.env.LABTRACK_STUDENT_PERSON_ID!;
  await context.addCookies([{ name: "labtrack_session", value: process.env.LABTRACK_BROWSER_SESSION!, url: origin }]);
  await page.setViewportSize({ width: 1280, height: 800 });

  async function expectStudentHoverCard(
    trigger: ReturnType<typeof page.getByRole>,
    {
      name,
      hasPortrait,
      placeholder,
      statusText,
      degreeText,
      enrollmentText,
    }: {
      name: string;
      hasPortrait: boolean;
      placeholder?: string;
      statusText: string;
      degreeText: string;
      enrollmentText: string;
    },
  ) {
    await trigger.hover();
    const card = page.getByRole("group", { name: `${name}的资料`, exact: true });
    await expect(card).toBeVisible();
    if (hasPortrait) {
      await expect(card.getByRole("img", { name: `${name}的头像` })).toHaveJSProperty("naturalWidth", 1);
    } else if (placeholder) {
      await expect(card.getByText(placeholder, { exact: true })).toBeVisible();
    }
    await expect(card.getByRole("term")).toHaveText(["在读状态", "指导教师", "研究方向", "学位", "入学"]);
    await expect(card.getByRole("definition")).toHaveText([statusText, "张导师", "人工智能", degreeText, enrollmentText]);
    await expect(card).not.toContainText(/S2026001|13800001234|示例街道|student-route@example/);
    await page.mouse.move(0, 0);
    await expect(card).toBeHidden();
  }

  // 1. 研究方向详情
  await page.goto(new URL("/directions", origin).href);
  await page.getByRole("link", { name: "人工智能", exact: true }).click();
  const dirStudentLink = page.getByRole("link", { name: "测试学生", exact: true });
  await expect(dirStudentLink).toHaveAttribute("href", `/people/${studentId}`);
  const dirStudentCell = page.getByRole("table").getByRole("cell").filter({ has: dirStudentLink });
  await expect(dirStudentCell.locator("img")).toHaveCount(0);
  await expectStudentHoverCard(dirStudentLink, {
    name: "测试学生",
    hasPortrait: true,
    statusText: "在读",
    degreeText: "学硕",
    enrollmentText: "2026-09",
  });

  // 2. 组会详情 & 汇报详情
  await page.goto(new URL("/meetings", origin).href);
  await page.getByRole("link", { name: "Calendar meeting 12", exact: true }).click();
  const meetingTables = page.getByRole("table");
  const agendaLink = meetingTables.nth(0).getByRole("link", { name: "测试学生", exact: true });
  await expect(agendaLink).toHaveAttribute("href", `/people/${studentId}`);
  await expect(meetingTables.nth(0).locator("img")).toHaveCount(0);
  await expectStudentHoverCard(agendaLink, {
    name: "测试学生",
    hasPortrait: true,
    statusText: "在读",
    degreeText: "学硕",
    enrollmentText: "2026-09",
  });
  const rosterTable = meetingTables.nth(1);
  await expect(rosterTable.getByRole("link", { name: "测试学生", exact: true })).toHaveAttribute("href", `/people/${studentId}`);
  await expect(rosterTable.getByRole("link", { name: "管理员" })).toHaveCount(0);

  await meetingTables.nth(0).getByRole("button", { name: /维护 \/ 查看|查看材料/ }).first().click();
  const presHeading = page.getByRole("heading", { level: 1 });
  const presLink = presHeading.getByRole("link", { name: "测试学生", exact: true });
  await expect(presLink).toHaveAttribute("href", `/people/${studentId}`);
  await expectStudentHoverCard(presLink, {
    name: "测试学生",
    hasPortrait: true,
    statusText: "在读",
    degreeText: "学硕",
    enrollmentText: "2026-09",
  });

  // 3. 汇报统计
  await page.goto(new URL("/meeting-stats", origin).href);
  const statsLink = page.getByRole("table").getByRole("link", { name: "测试学生", exact: true });
  await expect(statsLink).toHaveAttribute("href", `/people/${studentId}`);
  await expectStudentHoverCard(statsLink, {
    name: "测试学生",
    hasPortrait: true,
    statusText: "在读",
    degreeText: "学硕",
    enrollmentText: "2026-09",
  });

  // 4. 任务列表 & 任务详情
  await page.goto(new URL("/tasks", origin).href);
  const taskList = page.getByRole("region", { name: "任务列表", exact: true });
  await taskList.getByRole("textbox", { name: "搜索任务标题" }).fill("List task 03");
  const task03Item = taskList.locator("> ul > li").filter({
    has: page.getByRole("link", { name: "List task 03", exact: true }),
  });
  const taskAssigneeLink = task03Item.getByRole("link", { name: "测试学生", exact: true });
  await expect(taskAssigneeLink).toHaveAttribute("href", `/people/${studentId}`);
  await expect(task03Item.locator("img")).toHaveCount(0);
  await expectStudentHoverCard(taskAssigneeLink, {
    name: "测试学生",
    hasPortrait: true,
    statusText: "在读",
    degreeText: "学硕",
    enrollmentText: "2026-09",
  });
  await task03Item.getByRole("link", { name: "List task 03", exact: true }).click();
  const taskDetailAssignee = page.getByRole("link", { name: "测试学生", exact: true }).first();
  await expect(taskDetailAssignee).toHaveAttribute("href", `/people/${studentId}`);
  await expectStudentHoverCard(taskDetailAssignee, {
    name: "测试学生",
    hasPortrait: true,
    statusText: "在读",
    degreeText: "学硕",
    enrollmentText: "2026-09",
  });

  // 5. 论文台账 & 论文详情
  await page.goto(new URL("/publications", origin).href);
  const paper01Row = page.getByRole("listitem").filter({
    has: page.getByRole("link", { name: "Ledger paper 01", exact: true }),
  });
  const paperStudentLink = paper01Row.getByRole("link", { name: "测试学生", exact: true });
  await expect(paperStudentLink).toHaveAttribute("href", `/people/${studentId}`);
  await expect(paper01Row.getByRole("link", { name: "张导师" })).toHaveCount(0);
  await expectStudentHoverCard(paperStudentLink, {
    name: "测试学生",
    hasPortrait: true,
    statusText: "在读",
    degreeText: "学硕",
    enrollmentText: "2026-09",
  });
  await paper01Row.getByRole("link", { name: "Ledger paper 01", exact: true }).click();
  await expectStudentHoverCard(page.getByRole("link", { name: "测试学生", exact: true }), {
    name: "测试学生",
    hasPortrait: true,
    statusText: "在读",
    degreeText: "学硕",
    enrollmentText: "2026-09",
  });

  // 6. 著作台账 & 著作详情
  await page.goto(new URL("/books", origin).href);
  const book11Row = page.getByRole("listitem").filter({
    has: page.getByRole("link", { name: "Ledger book 11", exact: true }),
  });
  const bookStudentLink = book11Row.getByRole("link", { name: "测试学生", exact: true });
  await expect(bookStudentLink).toHaveAttribute("href", `/people/${studentId}`);
  await expect(book11Row.getByRole("link", { name: "张导师" })).toHaveCount(0);
  await expectStudentHoverCard(bookStudentLink, {
    name: "测试学生",
    hasPortrait: true,
    statusText: "在读",
    degreeText: "学硕",
    enrollmentText: "2026-09",
  });
  await book11Row.getByRole("link", { name: "Ledger book 11", exact: true }).click();
  await expectStudentHoverCard(page.getByRole("link", { name: "测试学生", exact: true }), {
    name: "测试学生",
    hasPortrait: true,
    statusText: "在读",
    degreeText: "学硕",
    enrollmentText: "2026-09",
  });

  // 7. 项目台账 & 项目详情（含无肖像毕业学生与有肖像参与学生）
  await page.goto(new URL("/projects", origin).href);
  await page.getByRole("navigation", { name: "分页" }).getByRole("button", { name: "下一页" }).click();
  const project10Row = page.getByRole("listitem").filter({
    has: page.getByRole("link", { name: "Ledger project 10", exact: true }),
  });
  const gradLeaderLink = project10Row.getByRole("link", { name: "毕业学生", exact: true });
  await expectStudentHoverCard(gradLeaderLink, {
    name: "毕业学生",
    hasPortrait: false,
    placeholder: "毕业",
    statusText: "已毕业 / 离组",
    degreeText: "专硕",
    enrollmentText: "2023-09",
  });
  await page.getByRole("navigation", { name: "分页" }).getByRole("button", { name: "上一页" }).click();
  await page.getByRole("link", { name: "Ledger project 01", exact: true }).click();
  await expect(page.getByRole("link", { name: "张导师" })).toHaveCount(0);
  const projectMemberLink = page.getByRole("link", { name: "测试学生", exact: true });
  await expectStudentHoverCard(projectMemberLink, {
    name: "测试学生",
    hasPortrait: true,
    statusText: "在读",
    degreeText: "学硕",
    enrollmentText: "2026-09",
  });
  await projectMemberLink.click();
  await expect(page).toHaveURL(new URL(`/people/${studentId}`, origin).href);
});

test("系统管理中的用户管理实时筛选完整结果，再按所选页容量分页", async ({ context, page }) => {
  const origin = process.env.LABTRACK_PUBLIC_URL!;
  await context.addCookies([{ name: "labtrack_session", value: process.env.LABTRACK_BROWSER_SESSION!, url: origin }]);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(new URL("/people", origin).href);

  const table = page.getByRole("table");
  const rows = table.getByRole("row").filter({ has: page.getByRole("cell") });
  const pagination = page.getByRole("navigation", { name: "分页" });
  const pageSize = pagination.getByRole("combobox", { name: "每页条数" });
  const toolbar = page.getByRole("group", { name: "用户筛选" });
  const search = toolbar.getByRole("textbox", { name: "按姓名筛选" });
  const kind = toolbar.getByRole("combobox", { name: "类别" });

  await expect(toolbar.getByRole("combobox")).toHaveCount(1);
  await expect(kind).toBeVisible();
  await expect(pagination).toContainText("共 38 条");
  await expect(pageSize).toHaveText("15 条/页");
  await expect(rows).toHaveCount(15);
  const nextPage = pagination.getByRole("button", { name: "下一页" });
  await nextPage.click();
  await expect(pagination).toContainText("2 / 3");
  await expect(rows).toHaveCount(15);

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
  await expect(pagination).toContainText("1 / 2");
  await expect(toolbar.getByRole("button", { name: "筛选", exact: true })).toHaveCount(0);

  await nextPage.click();
  await expect(pagination).toContainText("2 / 2");
  await search.fill("Roster member");
  await expect(pagination).toContainText("2 / 2");
  await search.fill("  Roster member  ");

  await kind.click();
  await page.getByRole("option", { name: "专职人员", exact: true }).click();
  await expect(pagination).toContainText("共 21 条");
  await expect(pagination).toContainText("1 / 2");
  await expect(rows).toHaveCount(15);
  await expect(table.getByRole("link", { name: "Roster member 01" })).toBeVisible();

  await nextPage.click();
  await expect(pagination).toContainText("2 / 2");
  await expect(rows).toHaveCount(6);
  await expect(nextPage).toBeDisabled();
  await expect(table.getByRole("link", { name: "Roster member 21" })).toBeVisible();

  await kind.hover();
  await toolbar.getByRole("button", { name: "清除选择" }).click();
  await expect(pagination).toContainText("共 22 条");
  await expect(pagination).toContainText("1 / 2");
  await expect(search).toHaveValue("  Roster member  ");

  const reset = toolbar.getByRole("button", { name: "重置" });
  await reset.click();
  await expect(pagination).toContainText("共 38 条");
  await expect(pagination).toContainText("1 / 3");
  await expect(rows).toHaveCount(15);
  await expect(search).toHaveValue("");

  await pageSize.click();
  await expect(page.getByRole("option")).toHaveText(["10 条/页", "15 条/页", "20 条/页", "50 条/页", "100 条/页"]);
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
  const staffName = page.getByRole("link", { name: "Roster member 01", exact: true });
  await staffName.hover();
  const staffCard = page.getByRole("group", { name: "Roster member 01的资料", exact: true });
  await expect(staffCard.getByRole("definition")).toHaveText(["—", "—", "—", "—", "—", "—", "—"]);
  await expect(staffCard.getByText("RO", { exact: true })).toBeVisible();
  await search.hover();
  await expect(staffCard).toBeHidden();
  await staffName.focus();
  await expect(staffCard).toBeVisible();
  await page.keyboard.press("Tab");
  const staffRow = table.getByRole("row").filter({ has: staffName });
  await expect(staffRow.getByRole("button", { name: "开户", exact: true })).toBeFocused();
});

test("用户管理操作列使用 InlineList 包裹悬停账号管理菜单与角色图标按钮", async ({ context, page }) => {
  const origin = process.env.LABTRACK_PUBLIC_URL!;
  await context.addCookies([{ name: "labtrack_session", value: process.env.LABTRACK_BROWSER_SESSION!, url: origin }]);
  await page.goto(new URL("/people", origin).href);

  const table = page.getByRole("table");
  const search = page.getByRole("textbox", { name: "按姓名筛选" });

  // Unopened account still renders the open-account action inside InlineList.
  await search.fill("Roster member 01");
  await search.press("Enter");
  const unopenedRow = table.getByRole("row").filter({ has: page.getByRole("link", { name: "Roster member 01", exact: true }) });
  await expect(unopenedRow.getByRole("button", { name: "开户" })).toBeVisible();
  await expect(unopenedRow.getByRole("button", { name: "账号管理" })).toHaveCount(0);
  await expect(unopenedRow.getByRole("button", { name: "角色" })).toHaveCount(0);

  // Admin's own row hides disable and impersonate options in the hover menu.
  await search.fill("管理员");
  await search.press("Enter");
  const adminRow = table.getByRole("row").filter({ has: page.getByRole("link", { name: "管理员", exact: true }) });
  const adminActionList = adminRow.getByRole("list");
  await expect(adminActionList.getByRole("listitem")).toHaveCount(2);
  await expect(adminActionList).not.toContainText("·");
  const adminAccountBtn = adminActionList.getByRole("button", { name: "账号管理" });
  const adminRoleBtn = adminActionList.getByRole("button", { name: "角色" });
  await expect(adminAccountBtn).toHaveClass(/mt-icon-btn/);
  await expect(adminRoleBtn).toHaveClass(/mt-icon-btn/);
  await adminAccountBtn.hover();
  const adminMenu = page.getByRole("menu", { name: "管理员 账号管理" });
  await expect(adminMenu).toBeVisible();
  await expect(adminMenu.getByRole("menuitem")).toHaveText(["生成密码重置链接", "强制下线", "初始设密"]);
  await expect(adminMenu.getByRole("menuitem", { name: "禁用账号" })).toHaveCount(0);
  await expect(adminMenu.getByRole("menuitem", { name: "切换至此身份" })).toHaveCount(0);
  await page.mouse.move(10, 10);
  await expect(adminMenu).toBeHidden();

  // Exercise account actions and role dialog on graduated student without affecting student_client.
  await search.fill("毕业学生");
  await search.press("Enter");
  const row = table.getByRole("row").filter({ has: page.getByRole("link", { name: "毕业学生", exact: true }) });
  const actionList = row.getByRole("list");
  await expect(actionList.getByRole("listitem")).toHaveCount(2);
  const accountBtn = actionList.getByRole("button", { name: "账号管理" });
  const roleBtn = actionList.getByRole("button", { name: "角色" });
  await expect(accountBtn).toHaveClass(/mt-icon-btn/);
  await expect(roleBtn).toHaveClass(/mt-icon-btn/);
  await expect(accountBtn).toHaveText("");
  await expect(roleBtn).toHaveText("");

  // Hover opens the dropdown menu with full options.
  await accountBtn.hover();
  const menu = page.getByRole("menu", { name: "毕业学生 账号管理" });
  await expect(menu).toBeVisible();
  await expect(menu.getByRole("menuitem")).toHaveText([
    "切换至此身份",
    "生成密码重置链接",
    "强制下线",
    "初始设密",
    "禁用账号",
  ]);

  // Initial setup dialog.
  await menu.getByRole("menuitem", { name: "初始设密" }).click();
  const setupDialog = page.getByRole("dialog", { name: "毕业学生 初始设密" });
  await expect(setupDialog).toBeVisible();
  await expect(setupDialog).toContainText("已使用");
  await setupDialog.getByRole("button", { name: "关闭" }).last().click();
  await expect(setupDialog).toBeHidden();

  // Password reset link dialog.
  await accountBtn.hover();
  await expect(menu).toBeVisible();
  await menu.getByRole("menuitem", { name: "生成密码重置链接" }).click();
  const resetDialog = page.getByRole("dialog", { name: "毕业学生 密码重置链接" });
  await expect(resetDialog).toBeVisible();
  await expect(resetDialog).toContainText("/reset-password#token=");
  await resetDialog.getByRole("button", { name: "完成" }).click();
  await expect(resetDialog).toBeHidden();

  // Disable account -> menu switches to enable -> re-enable account.
  await accountBtn.hover();
  await expect(menu).toBeVisible();
  await menu.getByRole("menuitem", { name: "禁用账号" }).click();
  await expect(row).toContainText("已禁用");
  await accountBtn.hover();
  await expect(menu).toBeVisible();
  await expect(menu.getByRole("menuitem")).toHaveText(["启用账号", "初始设密"]);
  await menu.getByRole("menuitem", { name: "启用账号" }).click();
  await expect(row).toContainText("已开户");

  // Server rejection displays error feedback and preserves table state.
  await page.route("**/api/admin/accounts/*/status", async (route) => {
    await route.fulfill({
      status: 409,
      contentType: "application/json",
      body: JSON.stringify({ code: "STALE_VERSION", message: "记录已更新，请刷新" }),
    });
  }, { times: 1 });
  await accountBtn.hover();
  await expect(menu).toBeVisible();
  await menu.getByRole("menuitem", { name: "禁用账号" }).click();
  await expect(page.getByText("记录已更新，请刷新")).toBeVisible();
  await expect(row).toContainText("已开户");

  // Role icon button shows tooltip on hover and opens the role management dialog.
  await roleBtn.hover();
  await expect(page.getByRole("tooltip")).toHaveText("角色");
  await roleBtn.click();
  const roleDialog = page.getByRole("dialog", { name: "毕业学生 的兼任角色" });
  await expect(roleDialog).toBeVisible();
  await expect(roleDialog.getByRole("switch", { name: "系统管理员" })).toBeVisible();
  await expect(roleDialog.getByRole("switch", { name: "团队秘书" })).toBeVisible();
  await roleDialog.getByRole("button", { name: "关闭" }).last().click();
  await expect(roleDialog).toBeHidden();

  // Switch identity from dropdown enters impersonation and can restore admin.
  await accountBtn.hover();
  await expect(menu).toBeVisible();
  await menu.getByRole("menuitem", { name: "切换至此身份" }).click();
  await expect(page.getByText("管理员 正在代办 毕业学生")).toBeVisible();
  await page.getByRole("button", { name: "退出切换" }).click();
  await expect(page.getByText("管理员 正在代办 毕业学生")).toBeHidden();
});
