import { expect, test, type Locator } from "@playwright/test";

test.use({ launchOptions: { executablePath: process.env.LABTRACK_CHROMIUM } });

test("论文台账先搜索当前范围的完整结果，再分页展示", async ({ context, page }) => {
  const origin = process.env.LABTRACK_PUBLIC_URL!;
  await context.addCookies([{ name: "labtrack_session", value: process.env.LABTRACK_BROWSER_SESSION!, url: origin }]);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(new URL("/publications", origin).href);

  const toolbar = page.getByRole("group", { name: "论文台账操作" });
  const search = toolbar.getByRole("textbox", { name: "搜索论文名称" });
  const scope = toolbar.getByRole("radiogroup", { name: "论文范围" });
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

  const secondPage = page.waitForResponse((response) =>
    response.url().includes("/api/publications?") && new URL(response.url()).searchParams.get("offset") === "10",
  );
  await nextPage.click();
  const response = await secondPage;
  expect(response.headers()["x-total-count"]).toBe("66");
  expect(await response.json()).toHaveLength(10);
  await expect(rows).toHaveText(["Ledger paper 10", "Ledger paper 12"]);
  const filtered = page.waitForResponse((response) =>
    response.url().includes("/api/publications?") && new URL(response.url()).searchParams.get("q") === "ledger PAPER 01",
  );
  await search.fill(" ledger PAPER 01 ");
  expect(new URL((await filtered).url()).searchParams.get("offset")).toBe("0");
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
  await scope.getByRole("radio", { name: "草稿", exact: true }).click();
  const advisorDraft = page.getByRole("listitem").filter({ hasText: "Ledger advisor draft" });
  const draftByline = advisorDraft.getByRole("list");
  await expect(draftByline).toHaveText("张导师*、测试学生*");
  await expect(draftByline.getByRole("listitem")).toHaveCount(1);
  await expect(draftByline.locator("sup")).toHaveText(["*", "*"]);
  await expect(rows).toHaveCount(0);
  await expect(scope.getByRole("radio")).toHaveCount(2);
  await scope.getByRole("radio", { name: "录用/发表", exact: true }).click();
  await expect(rows).toHaveCount(10);
  await expect(pagination).toContainText("1 / 7");
  await search.fill("Ledger paper");
  await expect(pagination).toContainText("1 / 2");
  await nextPage.click();
  await expect(rows.first()).toHaveText("Ledger paper 10");
  const filteredLedger = page.url();
  await rows.first().click();
  await expect(page).toHaveURL(/\/publications\/[\w-]+$/);
  await expect(page.getByRole("heading", { name: "Ledger paper 10" })).toBeVisible();
  await page.goBack();
  await expect(page).toHaveURL(filteredLedger);
  await expect(search).toHaveValue("Ledger paper");
  await expect(pagination).toContainText("2 / 2");
});

test("学生可打开论文登记表单并查看本人第一作者草稿", async ({ context, page }) => {
  const origin = process.env.LABTRACK_PUBLIC_URL!;
  await context.addCookies([{ name: "labtrack_session", value: process.env.LABTRACK_STUDENT_SESSION!, url: origin }]);
  await page.goto(new URL("/publications", origin).href);

  const toolbar = page.getByRole("group", { name: "论文台账操作" });
  const person = toolbar.getByRole("combobox", { name: "人员", exact: true });
  await person.click();
  await expect(page.getByRole("option")).toHaveText([
    "Roster member 22",
    "张导师",
    "测试学生",
    ...Array.from({ length: 11 }, (_, index) => `在读学生 ${String(index + 1).padStart(2, "0")}`),
    "毕业学生",
    "在读学生 12",
  ]);
  await person.press("Escape");
  const scope = toolbar.getByRole("radiogroup", { name: "论文范围" });
  await expect(scope.getByRole("radio")).toHaveCount(2);
  await scope.getByRole("radio", { name: "草稿", exact: true }).click();
  await expect(page.getByRole("link", { name: "Ledger student draft" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Ledger advisor draft" })).toHaveCount(0);

  await page.getByRole("button", { name: "登记论文" }).click();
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

test("论文台账可叠加人员署名模式、发表年月和期刊或会议系列", async ({ context, page }) => {
  const origin = process.env.LABTRACK_PUBLIC_URL!;
  await context.addCookies([{ name: "labtrack_session", value: process.env.LABTRACK_BROWSER_SESSION!, url: origin }]);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(new URL("/publications", origin).href);

  const toolbar = page.getByRole("group", { name: "论文台账操作" });
  const person = toolbar.getByRole("combobox", { name: "人员" });
  const role = toolbar.getByRole("combobox", { name: "署名模式" });
  const venue = toolbar.getByRole("combobox", { name: "发表刊物" });
  const search = toolbar.getByRole("textbox", { name: "搜索论文名称" });
  const rows = page.getByRole("link", { name: /^Ledger paper / });

  await page.getByRole("button", { name: "下一页" }).click();
  await expect(rows).toHaveText(["Ledger paper 10", "Ledger paper 12"]);
  await person.fill("张导师");
  await page.getByRole("option", { name: "张导师", exact: true }).click();
  await expect(rows.first()).toHaveText("Ledger paper 11");
  await expect(role).toHaveText("一作或通讯");
  await venue.fill("conference Alpha");
  await page.getByRole("option", { name: "Catalog conference Alpha（会议）", exact: true }).click();
  await expect(rows).toHaveText(["Ledger paper 11"]);
  await role.click();
  await page.getByRole("option", { name: "所有", exact: true }).click();
  await expect(rows).toHaveText(["Ledger paper 11", "Ledger paper 03"]);

  const start = toolbar.getByRole("combobox", { name: "发表年月 · 开始月份" });
  const end = toolbar.getByRole("combobox", { name: "发表年月 · 结束月份" });
  await start.fill("2026-02");
  await start.press("Enter");
  await end.fill("2026-02");
  await end.press("Enter");
  await expect(rows).toHaveText(["Ledger paper 11"]);
  await search.fill("paper 03");
  await expect(page.getByText("没有符合搜索条件的论文")).toBeVisible();
  await toolbar.getByRole("button", { name: "清除日期" }).click();
  await expect(rows).toHaveText(["Ledger paper 03"]);

  await search.clear();
  await venue.fill("浏览器测试期刊");
  await page.getByRole("option", { name: "浏览器测试期刊（期刊）", exact: true }).click();
  await expect(rows.first()).toHaveText("Ledger paper 01");
  await expect(rows).toHaveCount(9);
  await expect(venue).toBeInViewport();
  expect(await toolbar.evaluate((element) => element.scrollWidth)).toBeLessThanOrEqual(
    Math.ceil((await toolbar.boundingBox())!.width),
  );
});

test("同名同单位候选可用键盘选取，保存后保留人员 ID、位次和通讯标记", async ({ context, page }) => {
  const origin = process.env.LABTRACK_PUBLIC_URL!;
  const name = "同名成果合作者";
  const affiliation = "同一署名单位";
  const session = (value: string) => ({ name: "labtrack_session", value, url: origin });
  const admin = session(process.env.LABTRACK_BROWSER_SESSION!);
  const student = session(process.env.LABTRACK_STUDENT_SESSION!);
  await context.addCookies([admin]);

  const candidates = [];
  for (let index = 0; index < 2; index++) {
    const created = await page.request.post(new URL("/api/people", origin).href, {
      headers: { Origin: new URL(origin).origin },
      data: { name, kind: "external", affiliation },
    });
    expect(created.status(), await created.text()).toBe(201);
    const { id } = await created.json();
    candidates.push(String(id));
  }
  const [first, second] = candidates;
  const labelFor = (id: string) => `${name}（外部合作者 · ${affiliation}） · ${id.slice(0, 6)}`;

  await context.addCookies([student]);
  const publicList = await page.request.get(new URL("/api/people/contributor-candidates", origin).href);
  expect(publicList.ok()).toBeTruthy();
  const publicStudent = (await publicList.json()).find(
    ({ id }: { id: string }) => id === process.env.LABTRACK_STUDENT_PERSON_ID,
  );
  expect(publicStudent).toMatchObject({ advisorName: "张导师", enrollmentYear: "2026" });
  for (const field of ["loginEmail", "studentNumber", "phone", "homeAddress", "private"]) {
    expect(publicStudent).not.toHaveProperty(field);
  }

  await page.goto(new URL("/publications", origin).href);
  await page.getByRole("button", { name: "登记论文" }).click();
  const dialog = page.getByRole("dialog", { name: "登记论文" });
  await dialog.getByRole("textbox", { name: "论文名称" }).fill("键盘登记的同名署名论文");
  async function addBoth(dialog: Locator, field: string) {
    const add = dialog.getByRole("combobox", { name: field });
    await add.fill(name);
    await expect(page.getByRole("option")).toHaveText([labelFor(first), labelFor(second)].sort());
    for (const person of [first, second]) {
      await add.fill(person.slice(0, 6));
      await expect(page.getByRole("option", { name: labelFor(person) })).toBeVisible();
      await add.press("ArrowDown");
      await add.press("Enter");
      await expect(dialog.getByText(labelFor(person), { exact: true })).toBeVisible();
    }
  }
  await addBoth(dialog, "添加作者");
  const move = dialog.getByRole("button", { name: `上移 第 3 位作者 ${labelFor(second)}` });
  await move.press("Enter");
  const corresponding = dialog.getByRole("checkbox", { name: `通讯作者 第 2 位作者 ${labelFor(second)}` });
  await corresponding.press("Space");
  await expect(corresponding).toBeChecked();
  await dialog.getByRole("button", { name: "保存", exact: true }).press("Enter");
  await expect(page).toHaveURL(/\/publications\/[\w-]+$/);

  const saved = await page.request.get(new URL("/api" + new URL(page.url()).pathname, origin).href);
  expect(saved.ok()).toBeTruthy();
  expect((await saved.json()).authors).toMatchObject([
    { personId: process.env.LABTRACK_STUDENT_PERSON_ID, corresponding: false },
    { personId: second, corresponding: true },
    { personId: first, corresponding: false },
  ]);

  await context.addCookies([admin]);
  await page.goto(new URL("/books", origin).href);
  await page.getByRole("button", { name: "登记著作" }).click();
  const bookDialog = page.getByRole("dialog", { name: "登记著作" });
  await bookDialog.getByRole("textbox", { name: "题名" }).fill("键盘登记的同名署名著作");
  await bookDialog.getByRole("textbox", { name: "出版社" }).fill("署名测试出版社");
  await addBoth(bookDialog, "添加作者");
  await bookDialog.getByRole("button", { name: `上移 第 2 位作者 ${labelFor(second)}` }).press("Enter");
  await bookDialog.getByRole("button", { name: "保存", exact: true }).press("Enter");
  await expect(page).toHaveURL(/\/books\/[\w-]+$/);
  const book = await page.request.get(new URL("/api" + new URL(page.url()).pathname, origin).href);
  expect((await book.json()).authors.map(({ id }: { id: string }) => id)).toEqual([second, first]);

  await page.goto(new URL("/projects", origin).href);
  await page.getByRole("button", { name: "登记项目" }).click();
  const projectDialog = page.getByRole("dialog", { name: "登记项目" });
  await projectDialog.getByRole("textbox", { name: "项目名称" }).fill("键盘登记同名参与人");
  await projectDialog.getByRole("combobox", { name: "负责人" }).fill("张导师");
  await page.getByRole("option", { name: "张导师", exact: true }).click();
  await addBoth(projectDialog, "添加参与人");
  await projectDialog.getByRole("button", { name: `上移 第 2 位参与人 ${labelFor(second)}` }).press("Enter");
  await projectDialog.getByRole("button", { name: "保存", exact: true }).press("Enter");
  await expect(page).toHaveURL(/\/projects\/[\w-]+$/);
  const project = await page.request.get(new URL("/api" + new URL(page.url()).pathname, origin).href);
  expect((await project.json()).members.map(({ id }: { id: string }) => id)).toEqual([second, first]);
});
