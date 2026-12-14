import { expect, test } from "@playwright/test";

test.use({ launchOptions: { executablePath: process.env.LABTRACK_CHROMIUM } });

test("发表刊物以 DataTable 搜索期刊和会议、筛选等级及排序已录用数", async ({ context, page }) => {
  const origin = process.env.LABTRACK_PUBLIC_URL!;
  await context.addCookies([{ name: "labtrack_session", value: process.env.LABTRACK_BROWSER_SESSION!, url: origin }]);
  await page.goto(origin);

  const nav = page.getByRole("navigation", { name: "主导航" });
  const trail = page.getByRole("navigation", { name: "面包屑导航" });
  await expect(nav.getByText("发表刊物", { exact: true })).toBeVisible();
  await expect(nav.getByText("发表载体", { exact: true })).toHaveCount(0);
  await nav.getByText("发表刊物", { exact: true }).click();
  await expect(page).toHaveURL(new URL("/venues", origin).href);
  await expect(trail).toContainText("发表刊物");
  await expect(page.getByRole("heading", { name: "发表刊物", exact: true })).toBeVisible();

  const pageTabs = page.locator(".mt-page-layout-tabs");
  const tablist = pageTabs.getByRole("tablist", { name: "发表刊物类别" });
  const journalTab = tablist.getByRole("tab", { name: "期刊", exact: true });
  const conferenceTab = tablist.getByRole("tab", { name: "会议", exact: true });
  await expect(journalTab).toHaveAttribute("aria-selected", "true");
  await expect(conferenceTab).toHaveAttribute("aria-selected", "false");

  const journalPanel = pageTabs.getByRole("tabpanel", { name: "期刊" });
  const journalTable = journalPanel.getByRole("table");
  await expect(journalTable.getByRole("columnheader")).toHaveText(["期刊名称", "等级", "已录用"]);
  const journalToolbar = journalPanel.getByRole("group", { name: "期刊操作" });
  await expect(journalToolbar).toHaveAttribute("data-background", "white");
  await expect(journalToolbar).toHaveAttribute("data-control-style", "default");
  const journalSearch = journalToolbar.getByRole("textbox", { name: "搜索期刊名称或简称" });
  const levelFilter = journalToolbar.getByRole("combobox", { name: "等级", exact: true });
  const levelOptions = page.getByRole("listbox");
  await expect(levelFilter).toBeVisible();
  await expect(journalTable.getByRole("columnheader").filter({ hasText: "等级" }).getByRole("button")).toHaveCount(0);
  const journalPagination = journalPanel.getByRole("navigation", { name: "分页" });
  const journalRows = journalTable.getByRole("row").filter({ has: page.getByRole("link") });

  await expect(journalRows).toHaveCount(15);
  await expect(journalRows.filter({ hasText: "Catalog journal 01" }).getByRole("cell"))
    .toHaveText(["Catalog journal 01", "—", "0"]);
  await expect(journalPanel.getByRole("link", { name: "Catalog conference Alpha" })).toHaveCount(0);

  await journalPagination.getByRole("button", { name: "下一页" }).click();
  await expect(journalRows).toHaveCount(2);

  const acceptedHeader = journalTable.getByRole("columnheader", { name: "已录用", exact: true });
  const acceptedSort = acceptedHeader.getByRole("button", { name: "已录用", exact: true });
  await acceptedSort.click();
  await expect(acceptedHeader).toHaveAttribute("aria-sort", "descending");
  await expect(journalRows).toHaveCount(15);
  await expect(journalRows.nth(0).getByRole("cell").last()).toHaveText("55");
  await expect(journalRows.nth(1).getByRole("cell").last()).toHaveText("9");

  await acceptedSort.click();
  await expect(acceptedHeader).toHaveAttribute("aria-sort", "ascending");
  await expect(journalRows.nth(0).getByRole("cell").last()).toHaveText("0");
  await journalPagination.getByRole("button", { name: "下一页" }).click();
  await expect(journalRows.nth(0).getByRole("cell").last()).toHaveText("9");
  await expect(journalRows.nth(1).getByRole("cell").last()).toHaveText("55");
  await acceptedSort.click();
  await expect(acceptedHeader).not.toHaveAttribute("aria-sort");
  await expect(journalRows.first().getByRole("link")).toHaveText("Catalog journal 01");

  await journalPagination.getByRole("button", { name: "下一页" }).click();
  await levelFilter.click();
  await levelOptions.getByRole("option", { name: "CCF-B", exact: true }).click();
  await levelFilter.press("Escape");
  await expect(journalPagination.getByRole("button", { name: "第1页" })).toHaveAttribute("aria-current", "page");
  await expect(journalRows.getByRole("cell")).toHaveText(["Journal of Browser Tests", "CCF-B", "9"]);

  await journalSearch.fill(" bjt ");
  await expect(journalPanel.getByText("没有符合筛选条件的期刊")).toBeVisible();
  await levelFilter.click();
  await levelOptions.getByRole("option", { name: "SCI II", exact: true }).click();
  await levelFilter.press("Escape");
  await expect(journalRows.getByRole("cell")).toHaveText(["浏览器测试期刊", "CCF-A · SCI II", "55"]);

  await journalToolbar.getByRole("button", { name: "清除内容" }).click();
  await acceptedSort.click();
  await expect(journalRows.getByRole("link")).toHaveText(["浏览器测试期刊", "Journal of Browser Tests"]);
  await acceptedSort.click();
  await expect(journalRows.getByRole("link")).toHaveText(["Journal of Browser Tests", "浏览器测试期刊"]);
  await acceptedSort.click();
  await levelFilter.hover();
  await journalToolbar.getByRole("button", { name: "清除选择", exact: true }).click();
  await expect(journalRows).toHaveCount(15);

  await journalSearch.fill(" journal of browser ");
  await expect(journalRows).toHaveCount(1);
  await expect(journalPanel.getByRole("link", { name: "Journal of Browser Tests", exact: true })).toBeVisible();
  await expect(journalPagination.getByRole("button", { name: "第1页" })).toHaveAttribute("aria-current", "page");

  await journalSearch.fill(" bjt ");
  await expect(journalRows).toHaveCount(1);
  await expect(journalRows.getByRole("cell")).toHaveText(["浏览器测试期刊", "CCF-A · SCI II", "55"]);

  await journalSearch.fill("没有这个期刊");
  await expect(journalPanel.getByText("没有符合搜索条件的期刊")).toBeVisible();

  await journalToolbar.getByRole("button", { name: "清除内容" }).click();
  await expect(journalRows).toHaveCount(15);

  await conferenceTab.click();
  await expect(conferenceTab).toHaveAttribute("aria-selected", "true");
  const conferencePanel = pageTabs.getByRole("tabpanel", { name: "会议" });
  const conferenceTable = conferencePanel.getByRole("table");
  await expect(conferenceTable.getByRole("columnheader")).toHaveText(["会议名称", "等级", "已录用"]);
  const conferenceToolbar = conferencePanel.getByRole("group", { name: "会议操作" });
  const conferenceSearch = conferenceToolbar.getByRole("textbox", { name: "搜索会议名称" });
  const conferenceLevel = conferenceToolbar.getByRole("combobox", { name: "等级", exact: true });
  const conferencePagination = conferencePanel.getByRole("navigation", { name: "分页" });
  const conferenceRows = conferenceTable.getByRole("row").filter({ has: page.getByRole("link") });

  await expect(conferenceToolbar).toHaveAttribute("data-background", "white");
  await expect(conferenceToolbar).toHaveAttribute("data-control-style", "default");
  await expect(conferenceRows).toHaveCount(15);
  await expect(conferenceRows.first().getByRole("cell")).toHaveText(["Catalog conference 01", "—", "0"]);
  await expect(conferencePanel.getByRole("link", { name: "Journal of Browser Tests" })).toHaveCount(0);
  await conferencePagination.getByRole("button", { name: "下一页" }).click();
  await expect(conferencePagination.getByRole("button", { name: "第2页" })).toHaveAttribute("aria-current", "page");
  await expect(conferenceRows).toHaveCount(3);
  await conferenceLevel.click();
  await expect(levelOptions).not.toHaveAttribute("aria-multiselectable", "true");
  await levelOptions.getByRole("option", { name: "CCF-A", exact: true }).click();
  await expect(conferencePagination.getByRole("button", { name: "第1页" })).toHaveAttribute("aria-current", "page");
  await expect(conferencePagination.getByRole("button", { name: "下一页" })).toBeEnabled();
  await expect(conferenceRows.first().getByRole("cell")).toHaveText(["Catalog conference 02", "CCF-A", "0"]);

  await conferenceSearch.fill(" beta ");
  await expect(conferencePanel.getByText("没有符合筛选条件的会议")).toBeVisible();
  await conferenceLevel.click();
  await levelOptions.getByRole("option", { name: "CCF-B", exact: true }).click();
  await expect(conferenceRows.getByRole("cell")).toHaveText(["Catalog conference Beta", "CCF-B", "0"]);
  await conferenceSearch.fill("alpha");
  await expect(conferencePanel.getByText("没有符合筛选条件的会议")).toBeVisible();
  await conferenceLevel.hover();
  await conferenceToolbar.getByRole("button", { name: "清除选择", exact: true }).click();
  await expect(conferenceRows.getByRole("cell")).toHaveText(["Catalog conference Alpha", "CCF-A", "2"]);
  await conferenceToolbar.getByRole("button", { name: "清除内容" }).click();
  await expect(conferenceRows).toHaveCount(15);
  await conferenceTable.getByRole("button", { name: "已录用", exact: true }).click();
  await expect(conferenceRows.first().getByRole("link")).toHaveText("Catalog conference Alpha");
  await conferencePanel.getByRole("link", { name: "Catalog conference Alpha", exact: true }).click();
  await expect(page).toHaveURL(/\/venues\/[\w-]+$/);
  await expect(page.getByRole("heading", { name: "Catalog conference Alpha", exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: "会议届次", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "编辑会议", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "删除会议", exact: true })).toBeVisible();
  await expect(trail).toContainText("发表刊物");

  await nav.getByText("发表刊物", { exact: true }).click();
  await journalPanel.getByRole("link", { name: "Catalog journal 01", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Catalog journal 01", exact: true })).toBeVisible();
});

test("管理员可在对应标签页新建期刊与会议，普通学生仅可查阅", async ({ context, page }) => {
  const origin = process.env.LABTRACK_PUBLIC_URL!;
  await context.addCookies([{ name: "labtrack_session", value: process.env.LABTRACK_BROWSER_SESSION!, url: origin }]);
  await page.goto(new URL("/venues", origin).href);

  const pageTabs = page.locator(".mt-page-layout-tabs");
  const journalPanel = pageTabs.getByRole("tabpanel", { name: "期刊" });
  await journalPanel.getByRole("button", { name: "新建期刊", exact: true }).click();
  const journalDialog = page.getByRole("dialog", { name: "新建期刊" });
  await expect(journalDialog).toBeVisible();
  await journalDialog.getByRole("textbox", { name: "名称" }).fill("新建测试期刊");
  await journalDialog.getByRole("button", { name: "保存", exact: true }).click();
  await expect(page).toHaveURL(/\/venues\/[\w-]+$/);
  await expect(page.getByRole("heading", { name: "新建测试期刊", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "编辑期刊", exact: true })).toBeVisible();

  await page.goto(new URL("/venues", origin).href);
  await pageTabs.getByRole("tab", { name: "会议", exact: true }).click();
  const conferencePanel = pageTabs.getByRole("tabpanel", { name: "会议" });
  await conferencePanel.getByRole("button", { name: "新建会议", exact: true }).click();
  const conferenceDialog = page.getByRole("dialog", { name: "新建会议" });
  await expect(conferenceDialog).toBeVisible();
  await conferenceDialog.getByRole("textbox", { name: "名称" }).fill("新建测试会议");
  await conferenceDialog.getByRole("button", { name: "保存", exact: true }).click();
  await expect(page).toHaveURL(/\/venues\/[\w-]+$/);
  await expect(page.getByRole("heading", { name: "新建测试会议", exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: "会议届次", exact: true })).toBeVisible();

  await context.clearCookies();
  await context.addCookies([{ name: "labtrack_session", value: process.env.LABTRACK_STUDENT_SESSION!, url: origin }]);
  await page.goto(new URL("/venues", origin).href);
  await expect(pageTabs.getByRole("tabpanel", { name: "期刊" }).getByRole("button", { name: "新建期刊" })).toHaveCount(0);
  await pageTabs.getByRole("tab", { name: "会议", exact: true }).click();
  await expect(conferencePanel.getByRole("button", { name: "新建会议" })).toHaveCount(0);
  await conferencePanel.getByRole("textbox", { name: "搜索会议名称" }).fill("新建测试会议");
  await expect(conferencePanel.getByRole("link", { name: "新建测试会议", exact: true })).toBeVisible();
});

test("管理员可以修改和清空期刊资料，学生可查阅", async ({ context, page }) => {
  const origin = process.env.LABTRACK_PUBLIC_URL!;
  await context.addCookies([{ name: "labtrack_session", value: process.env.LABTRACK_BROWSER_SESSION!, url: origin }]);
  const headers = { Origin: new URL(origin).origin };
  const name = "期刊编辑浏览器测试";
  const created = await page.request.post(new URL("/api/venues", origin).href, {
    headers, data: { kind: "journal", name },
  });
  expect(created.status(), await created.text()).toBe(201);
  const { id, version } = await created.json();
  const url = new URL(`/venues/${id}`, origin).href;
  const seeded = await page.request.patch(new URL(`/api/venues/${id}`, origin).href, {
    headers, data: { name, version, abbreviation: "Bjt", journalLevels: ["CCF_A", "SCI_II"] },
  });
  expect(seeded.ok(), await seeded.text()).toBe(true);
  await page.goto(url);
  const editButton = page.getByRole("button", { name: "编辑期刊", exact: true });
  const editor = page.getByRole("dialog", { name: "编辑期刊" });
  const abbreviation = editor.getByRole("textbox", { name: "简称", exact: true });
  const issn = editor.getByRole("textbox", { name: "ISSN", exact: true });
  const cn = editor.getByRole("textbox", { name: "CN 刊号", exact: true });
  const publisher = editor.getByRole("textbox", { name: "出版社", exact: true });
  const levels = editor.getByRole("combobox", { name: "等级", exact: true });
  const options = page.getByRole("listbox");
  const save = editor.getByRole("button", { name: "保存", exact: true });

  await editButton.click();
  await expect(abbreviation).toHaveValue("Bjt");
  await expect(editor.getByRole("button", { name: "移除 CCF-A", exact: true })).toBeVisible();
  await expect(editor.getByRole("button", { name: "移除 SCI II", exact: true })).toBeVisible();
  await abbreviation.fill(" ReBJT ");
  await issn.fill("1234-567X");
  await cn.fill("11-1234/T");
  await publisher.fill("测试出版社");
  await levels.click();
  await options.getByRole("option", { name: "SCI II", exact: true }).click();
  await options.getByRole("option", { name: "EI期刊", exact: true }).click();
  await levels.press("Escape");
  await save.click();
  await expect(editor).toBeHidden();

  await page.goto(new URL("/venues", origin).href);
  await page.getByRole("textbox", { name: "搜索期刊名称或简称" }).fill("rebjt");
  await expect(page.getByRole("row").filter({ hasText: name }).getByRole("cell"))
    .toHaveText([name, "CCF-A · EI期刊", "0"]);
  await page.getByRole("link", { name, exact: true }).click();
  await editButton.click();
  await expect(abbreviation).toHaveValue("ReBJT");
  await expect(issn).toHaveValue("1234-567X");
  await expect(cn).toHaveValue("11-1234/T");
  await expect(publisher).toHaveValue("测试出版社");
  await expect(editor.getByRole("button", { name: "移除 CCF-A", exact: true })).toBeVisible();
  await expect(editor.getByRole("button", { name: "移除 EI期刊", exact: true })).toBeVisible();

  for (const field of [abbreviation, issn, cn, publisher]) await field.clear();
  await levels.hover();
  await editor.getByRole("button", { name: "清除选择", exact: true }).click();
  await save.click();
  await expect(editor).toBeHidden();
  await page.reload();
  await editButton.click();
  for (const field of [abbreviation, issn, cn, publisher]) await expect(field).toHaveValue("");
  await levels.click();
  await expect(options).toBeVisible();
  await expect(options.getByRole("option", { selected: true })).toHaveCount(0);

  await context.clearCookies();
  await context.addCookies([{ name: "labtrack_session", value: process.env.LABTRACK_STUDENT_SESSION!, url: origin }]);
  await page.goto(url);
  await expect(page.getByRole("heading", { name, exact: true })).toBeVisible();
  await expect(editButton).toHaveCount(0);
});

test("会议和届次的编辑控件回填、保存和清空资料", async ({ context, page }) => {
  const origin = process.env.LABTRACK_PUBLIC_URL!;
  await context.addCookies([{ name: "labtrack_session", value: process.env.LABTRACK_BROWSER_SESSION!, url: origin }]);
  const headers = { Origin: new URL(origin).origin };
  const name = "会议资料浏览器测试";
  const created = await page.request.post(new URL("/api/venues", origin).href, {
    headers, data: { kind: "conference", name },
  });
  expect(created.status(), await created.text()).toBe(201);
  const conference = await created.json();
  const venueApi = new URL(`/api/venues/${conference.id}`, origin).href;
  const venuePage = new URL(`/venues/${conference.id}`, origin).href;
  const seeded = await page.request.patch(venueApi, {
    headers, data: { name, version: conference.version, abbreviation: "BCT", conferenceLevel: "ccf_a" },
  });
  expect(seeded.ok(), await seeded.text()).toBe(true);
  const entry = await page.request.post(`${venueApi}/editions`, {
    headers, data: { name: "年度大会", year: 2027 },
  });
  expect(entry.status(), await entry.text()).toBe(201);
  const edition = await entry.json();
  const editionSeed = await page.request.patch(`${venueApi}/editions/${edition.id}`, {
    headers, data: {
      name: edition.name, year: edition.year, version: edition.version,
      sessionNumber: 17, country: "新加坡", hostCity: "新加坡", publisher: "旧出版社",
      isbn: "978-1-2345-6789-0", issn: "1234-567X",
      startedAt: "2027-04-10T00:00:00Z", endedAt: "2027-04-12T00:00:00Z",
    },
  });
  expect(editionSeed.ok(), await editionSeed.text()).toBe(true);

  await page.goto(venuePage);
  const conferenceButton = page.getByRole("button", { name: "编辑会议", exact: true });
  const conferenceEditor = page.getByRole("dialog", { name: "编辑会议" });
  const abbreviation = conferenceEditor.getByRole("textbox", { name: "简称", exact: true });
  const level = conferenceEditor.getByRole("combobox", { name: "等级", exact: true });
  const options = page.getByRole("listbox");
  await conferenceButton.click();
  await expect(abbreviation).toHaveValue("BCT");
  await expect(level).toContainText("CCF-A");
  await abbreviation.fill("BCT-NEW");
  await level.click();
  await options.getByRole("option", { name: "CCF-C", exact: true }).click();
  await conferenceEditor.getByRole("button", { name: "保存", exact: true }).click();
  await expect(conferenceEditor).toBeHidden();

  await page.goto(new URL("/venues", origin).href);
  await page.getByRole("tab", { name: "会议", exact: true }).click();
  await page.getByRole("textbox", { name: "搜索会议名称" }).fill(name);
  const row = page.getByRole("row").filter({ has: page.getByRole("link", { name, exact: true }) });
  await expect(row.getByRole("cell")).toHaveText([name, "CCF-C", "0"]);
  await row.getByRole("link").click();
  await conferenceButton.click();
  await expect(abbreviation).toHaveValue("BCT-NEW");
  await abbreviation.clear();
  await level.hover();
  await conferenceEditor.getByRole("button", { name: "清除选择", exact: true }).click();
  await conferenceEditor.getByRole("button", { name: "保存", exact: true }).click();
  await expect(conferenceEditor).toBeHidden();

  const editionButton = page.getByRole("button", { name: "编辑届次", exact: true });
  const editionEditor = page.getByRole("dialog", { name: "编辑届次" });
  const editionSave = editionEditor.getByRole("button", { name: "保存", exact: true });
  const sessionNumber = editionEditor.getByRole("spinbutton", { name: "届数" });
  const start = editionEditor.getByRole("combobox", { name: "开始日期" });
  const end = editionEditor.getByRole("combobox", { name: "结束日期" });
  const textValues = [
    ["国家或地区", "新加坡", "中国"],
    ["举办城市", "新加坡", "上海"],
    ["出版社", "旧出版社", "新出版社"],
    ["ISBN", "978-1-2345-6789-0", "978-7-0000-0000-1"],
    ["ISSN", "1234-567X", "2049-3630"],
  ];
  await editionButton.click();
  await expect(editionEditor.getByRole("spinbutton", { name: "年份" })).toHaveValue("2027");
  await expect(sessionNumber).toHaveValue("17");
  await sessionNumber.fill("18");
  for (const [label, before, after] of textValues) {
    const field = editionEditor.getByRole("textbox", { name: label, exact: true });
    await expect(field).toHaveValue(before);
    await field.fill(after);
  }
  await expect(start).toHaveValue("2027-04-10");
  await expect(end).toHaveValue("2027-04-12");
  await end.fill("2027-04-09");
  await end.press("Tab");
  await editionSave.click();
  await expect(editionEditor.getByRole("alert")).toContainText("开始日期不能晚于结束日期");
  await start.fill("2027-04-18");
  await start.press("Tab");
  await end.fill("2027-04-20");
  await end.press("Tab");
  await editionSave.click();
  await expect(editionEditor).toBeHidden();

  await page.reload();
  await conferenceButton.click();
  await expect(abbreviation).toHaveValue("");
  await level.click();
  await expect(options.getByRole("option", { selected: true })).toHaveCount(0);
  await page.goto(venuePage);
  await editionButton.click();
  await expect(sessionNumber).toHaveValue("18");
  await sessionNumber.clear();
  for (const [label, , after] of textValues) {
    const field = editionEditor.getByRole("textbox", { name: label, exact: true });
    await expect(field).toHaveValue(after);
    await field.clear();
  }
  await expect(start).toHaveValue("2027-04-18");
  await expect(end).toHaveValue("2027-04-20");
  await start.clear();
  await start.press("Tab");
  await end.clear();
  await end.press("Tab");
  await editionSave.click();
  await expect(editionEditor).toBeHidden();
  await page.reload();
  await editionButton.click();
  for (const field of [sessionNumber, start, end]) await expect(field).toHaveValue("");
  for (const [label] of textValues) {
    await expect(editionEditor.getByRole("textbox", { name: label, exact: true })).toHaveValue("");
  }

  await context.clearCookies();
  await context.addCookies([{ name: "labtrack_session", value: process.env.LABTRACK_STUDENT_SESSION!, url: origin }]);
  await page.goto(venuePage);
  await expect(page.getByRole("heading", { name, exact: true })).toBeVisible();
  await expect(conferenceButton).toHaveCount(0);
  await expect(editionButton).toHaveCount(0);
});
