import { expect, test } from "@playwright/test";

test.use({ launchOptions: { executablePath: process.env.LABTRACK_CHROMIUM } });

test("三类成果台账默认按对应年月倒序，搜索后保留顺序", async ({ context, page }) => {
  const origin = process.env.LABTRACK_PUBLIC_URL!;
  await context.addCookies([{ name: "labtrack_session", value: process.env.LABTRACK_ADMIN_SESSION!, url: origin }]);

  const ledgers = [
    {
      path: "/publications",
      searchLabel: "搜索论文名称",
      query: "Paper",
      titles: ["Advisor First Paper", "中文通讯作者论文", "Advisor Coauthor Only Paper", "Accepted Paper Without Publication Month"],
      filteredTitles: ["Advisor First Paper", "Advisor Coauthor Only Paper", "Accepted Paper Without Publication Month"],
    },
    {
      path: "/projects",
      searchLabel: "项目名称或资助编号",
      query: "Led",
      titles: ["Advisor Led Shared Project", "Advisor Participated Project", "Advisor Led Private Project"],
      filteredTitles: ["Advisor Led Shared Project", "Advisor Led Private Project"],
    },
    {
      path: "/books",
      searchLabel: "搜索题名或出版社",
      query: "book",
      titles: ["Advisor Monograph", "Advisor Methods Book", "Advisor Textbook"],
      filteredTitles: ["Advisor Methods Book", "Advisor Textbook"],
    },
  ];
  for (const { path, searchLabel, query, titles, filteredTitles } of ledgers) {
    await page.goto(new URL(path, origin).href);
    const rows = page.getByRole("listitem").getByRole("link").filter({ hasText: new RegExp(titles.join("|")) });
    await expect(rows).toHaveText(titles);
    await page.getByRole("textbox", { name: searchLabel }).fill(query);
    await expect(rows).toHaveText(filteredTitles);
  }
});

test("登录成员可访问他人个人学术成果主页，通过 RadioGroup 切换论文与项目范围并全部使用 ol 列表", async ({
  context,
  page,
}) => {
  const origin = process.env.LABTRACK_PUBLIC_URL!;
  const advisorId = process.env.LABTRACK_ADVISOR_PERSON_ID!;
  const studentId = process.env.LABTRACK_STUDENT_PERSON_ID!;

  // Unauthenticated access redirects to login.
  await page.goto(new URL(`/people/${advisorId}/achievements`, origin).href);
  await expect(page).toHaveURL(new URL("/login", origin).href);

  // Logged-in student views advisor's academic homepage.
  await context.addCookies([
    { name: "labtrack_session", value: process.env.LABTRACK_STUDENT_SESSION!, url: origin },
  ]);
  await page.goto(new URL(`/people/${advisorId}/achievements`, origin).href);

  await expect(page.getByRole("heading", { name: "张导师的学术成果", exact: true })).toBeVisible();
  const trail = page.getByRole("navigation", { name: "面包屑导航" });
  const current = trail.locator('[aria-current="page"]');
  await expect(current).toHaveText("张导师的学术成果");
  await expect(trail.getByRole("link", { name: "学生名册", exact: true })).toBeVisible();
  await expect(current.locator("svg.lucide-house")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "个人科研佐证", exact: true })).toHaveCount(0);

  // Verify all 3 lists render native <ol> via mtone List (ol.mt-native-list).
  const paperList = page.locator('ol.mt-native-list[aria-label="论文列表"]');
  const projectList = page.locator('ol.mt-native-list[aria-label="项目列表"]');
  const bookList = page.locator('ol.mt-native-list[aria-label="著作列表"]');
  await expect(paperList).toBeVisible();
  await expect(projectList).toBeVisible();
  await expect(bookList).toBeVisible();

  for (const list of [paperList, projectList, bookList]) {
    const item = list.getByRole("listitem").first();
    await expect(item).toHaveCSS("padding-block-start", "0px");
    await expect(item).toHaveCSS("padding-block-end", "0px");
  }

  // Papers: default is 第一或通讯 (2 papers: first + corresponding; excludes coauthor-only and drafts).
  const paperGroup = page.getByRole("radiogroup", { name: "论文范围" });
  const paperFirstOrCorr = paperGroup.getByRole("radio", { name: "第一或通讯" });
  const paperAll = paperGroup.getByRole("radio", { name: "所有参与" });
  await expect(paperFirstOrCorr).toHaveAttribute("aria-checked", "true");
  const paperItems = paperList.locator("> li.mt-native-list-item");
  await expect(paperItems).toHaveCount(2);

  // Paper items have no divider border and do not show status tags (已发表 / 已录用).
  await expect(paperItems.nth(1)).toHaveCSS("border-top-width", "0px");
  await expect(paperList.getByText("已发表")).toHaveCount(0);
  await expect(paperList.getByText("已录用")).toHaveCount(0);

  // First item: English journal paper in APA 7 with English Surname, F. names and italicized venue & volume.
  const firstPaper = paperItems.nth(0);
  await expect(firstPaper).toHaveText(
    "Zhang, W., & Liu, F. (2026). Advisor First Paper. Journal of LabTrack, 12(2), 311. https://doi.org/10.3390/test12020311",
  );
  await expect(firstPaper.getByRole("link", { name: "Advisor First Paper", exact: true })).toBeVisible();
  await expect(firstPaper.locator("strong")).toHaveText(["Zhang, W."]);
  await expect(firstPaper.locator("em")).toHaveText(["Journal of LabTrack", "12"]);
  await expect(firstPaper.getByRole("link", { name: "https://doi.org/10.3390/test12020311", exact: true })).toHaveAttribute(
    "href",
    "https://doi.org/10.3390/test12020311",
  );

  // Second item: Chinese journal paper (accepted) in APA 7 with Chinese names joined by comma, no status tag.
  const secondPaper = paperItems.nth(1);
  await expect(secondPaper).toHaveText(
    "王同学, 张导师*. (2026). 中文通讯作者论文. 计算机应用研究, 39(6), 1622–1632. https://doi.org/10.19734/test.2026.06",
  );
  const studentAuthorLink = secondPaper.getByRole("link", { name: "王同学", exact: true });
  await expect(studentAuthorLink).toHaveAttribute("href", `/people/${studentId}`);
  await studentAuthorLink.hover();
  const studentAuthorCard = page.getByRole("group", { name: "王同学的资料", exact: true });
  await expect(studentAuthorCard).toBeVisible();
  await expect(studentAuthorCard.getByText("王同", { exact: true })).toBeVisible();
  await expect(studentAuthorCard.getByText("Ming Wang", { exact: true })).toBeVisible();
  await expect(studentAuthorCard.getByRole("term")).toHaveText(["在读状态", "指导教师", "研究方向", "学位", "入学"]);
  await expect(studentAuthorCard.getByRole("definition")).toHaveText(["在读", "张导师", "智能计算", "博士", "2024-09"]);
  await page.mouse.move(0, 0);
  await expect(studentAuthorCard).toBeHidden();
  await expect(secondPaper.getByRole("link", { name: "中文通讯作者论文", exact: true })).toBeVisible();
  await expect(secondPaper.locator("strong")).toHaveText(["张导师"]);
  await expect(secondPaper.locator("sup")).toHaveText(["*"]);
  await expect(secondPaper.locator("em")).toHaveText(["计算机应用研究", "39"]);

  await expect(paperList.getByText("Advisor Coauthor Only Paper")).toHaveCount(0);
  await expect(paperList.getByText("Advisor Draft Paper")).toHaveCount(0);

  // Switch papers to 所有参与 -> includes coauthor-only English conference paper, still excludes drafts.
  await paperAll.click();
  await expect(paperAll).toHaveAttribute("aria-checked", "true");
  await expect(paperItems).toHaveCount(3);
  const thirdPaper = paperItems.nth(2);
  await expect(thirdPaper).toHaveText(
    "Chen, L., Zhang, W., & Li, H.* (2026). Advisor Coauthor Only Paper. In International Conference on Intelligent Computing (pp. 65–76). Singapore: Springer Nature Singapore. https://doi.org/10.1007/test-65",
  );
  await expect(thirdPaper.getByRole("link", { name: "Advisor Coauthor Only Paper", exact: true })).toBeVisible();
  await expect(thirdPaper.locator("em")).toHaveText(["International Conference on Intelligent Computing"]);
  await expect(paperList.getByText("Advisor Draft Paper")).toHaveCount(0);

  // Projects: default is 主持 (2 led projects; excludes participated project).
  const projectGroup = page.getByRole("radiogroup", { name: "项目范围" });
  const projectLeader = projectGroup.getByRole("radio", { name: "主持" });
  const projectAll = projectGroup.getByRole("radio", { name: "所有", exact: true });
  const projectItems = projectList.locator("> li.mt-native-list-item");
  const sharedProject = "国家自然科学基金, Advisor Led Shared Project（NSFC-001）, 主持, 2025年1月, 在研";
  const privateProject = "Advisor Led Private Project, 主持, 已结题";
  await expect(projectLeader).toHaveAttribute("aria-checked", "true");
  await expect.poll(() => projectItems.allTextContents()).toEqual([sharedProject, privateProject]);
  await expect(projectItems.nth(1)).toHaveCSS("border-top-width", "0px");
  // Shared led project is a link for this student; private led project is plain text (no broken link).
  await expect(projectList.getByRole("link", { name: "Advisor Led Shared Project", exact: true })).toBeVisible();
  await expect(projectList.getByText("Advisor Led Private Project", { exact: true })).toBeVisible();
  await expect(projectList.getByRole("link", { name: "Advisor Led Private Project", exact: true })).toHaveCount(0);
  await expect(projectList.getByText("Advisor Participated Project")).toHaveCount(0);

  // Switch projects to 所有 -> shows the profile owner's role in all 3 projects.
  await projectAll.click();
  await expect(projectAll).toHaveAttribute("aria-checked", "true");
  await expect.poll(() => projectItems.allTextContents()).toEqual([
    sharedProject,
    "省基金, Advisor Participated Project（PROV-003）, 参与, 2024年6月, 在研",
    privateProject,
  ]);
  await expect(projectList.getByText("Advisor Participated Project", { exact: true })).toBeVisible();
  await expect(projectList.getByRole("link", { name: "Advisor Participated Project", exact: true })).toHaveCount(0);

  const bookItems = bookList.locator("> li.mt-native-list-item");
  await expect.poll(() => bookItems.allTextContents()).toEqual([
    "《Advisor Monograph》, 张导师、已离组成员, 科学出版社, 2026年4月, ISBN: 978-0-306-40615-7",
    "《Advisor Textbook》, 李导师、张导师, 高等教育出版社",
  ]);
  await expect(bookItems.nth(1)).toHaveCSS("border-block-start-width", "0px");
  await expect(bookItems.first().locator("time")).toHaveAttribute("datetime", "2026-04");
  await expect(bookList.locator("strong")).toHaveCount(0);
  await expect(bookList.getByRole("link", { name: "《Advisor Monograph》", exact: true })).toBeVisible();
  await expect(bookList.getByRole("link", { name: "《Advisor Textbook》", exact: true })).toBeVisible();
  const departedBookAuthor = bookList.getByRole("link", { name: "已离组成员", exact: true });
  await expect(departedBookAuthor).toHaveAttribute("href", `/people/${process.env.LABTRACK_DEPARTED_PERSON_ID}`);
  await departedBookAuthor.hover();
  const departedAuthorCard = page.getByRole("group", { name: "已离组成员的资料", exact: true });
  await expect(departedAuthorCard).toBeVisible();
  await expect(departedAuthorCard.getByText("已离", { exact: true })).toBeVisible();
  await expect(departedAuthorCard.getByRole("definition")).toHaveText(["已毕业 / 离组", "—", "—", "学硕", "2026-09"]);
  await page.mouse.move(0, 0);
  await expect(departedAuthorCard).toBeHidden();

  // Navigate to own academic homepage from sidebar and verify default RadioGroup scopes reset.
  const nav = page.getByRole("navigation", { name: "主导航" });
  await expect(nav.locator(".mt-nav-item").first()).toHaveText("个人主页");
  await expect(nav.getByText("个人科研佐证", { exact: true })).toHaveCount(0);
  await nav.getByText("个人主页", { exact: true }).click();
  await expect(page).toHaveURL(new URL(`/people/${studentId}/achievements`, origin).href);
  await expect(page.getByRole("heading", { name: "个人主页", exact: true })).toBeVisible();
  await expect(current).toHaveText("个人主页");
  await expect(current.locator("svg.lucide-house")).toBeVisible();
  await expect(page.locator(".mt-page-layout-header").getByText("在组", { exact: true })).toBeVisible();
  await expect(page.getByRole("radiogroup", { name: "论文范围" }).getByRole("radio", { name: "第一或通讯" })).toHaveAttribute(
    "aria-checked",
    "true",
  );
  await expect(page.getByRole("radiogroup", { name: "项目范围" }).getByRole("radio", { name: "主持" })).toHaveAttribute(
    "aria-checked",
    "true",
  );
  await expect(page.getByText("暂无主持项目", { exact: true })).toBeVisible();
  await projectAll.click();
  await expect(projectItems).toHaveText(["国家自然科学基金, Advisor Led Shared Project（NSFC-001）, 参与, 2025年1月, 在研"]);
  await expect(projectList.getByRole("link", { name: "Advisor Led Shared Project", exact: true })).toBeVisible();

  const actions = page.locator(".mt-page-layout-actions");
  await actions.getByRole("button", { name: "个人科研佐证", exact: true }).click();
  await expect(page).toHaveURL(new URL("/evidence", origin).href);
  await expect(page.getByRole("heading", { name: "个人科研佐证", exact: true })).toBeVisible();
  await page.getByRole("navigation", { name: "面包屑导航" }).getByRole("link", { name: "个人主页" }).click();
  await expect(page).toHaveURL(new URL(`/people/${studentId}/achievements`, origin).href);

  // Navigate to person detail and back via 学术成果主页 button.
  await page.getByRole("button", { name: "查看档案", exact: true }).click();
  await expect(page).toHaveURL(new URL(`/people/${studentId}`, origin).href);
  await page.getByRole("button", { name: "学术成果主页", exact: true }).click();
  await expect(page).toHaveURL(new URL(`/people/${studentId}/achievements`, origin).href);

  // Navigate via 我的资料 -> 学术成果主页 and account menu -> 个人主页.
  await page.goto(new URL("/profile", origin).href);
  await page.getByRole("button", { name: "学术成果主页", exact: true }).click();
  await expect(page).toHaveURL(new URL(`/people/${studentId}/achievements`, origin).href);
  await page.goto(new URL("/students", origin).href);
  await page.getByRole("button", { name: "王同学", exact: true }).click();
  await page.getByRole("menuitem", { name: "个人主页" }).click();
  await expect(page).toHaveURL(new URL(`/people/${studentId}/achievements`, origin).href);

  // Narrow mobile viewport: segmented RadioGroup headers and ordered lists do not overflow horizontally.
  await page.setViewportSize({ width: 375, height: 667 });
  await page.goto(new URL(`/people/${advisorId}/achievements`, origin).href);
  await expect(paperList).toBeVisible();
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth),
  ).toBe(true);
  await page.goto(new URL(`/people/${studentId}/achievements`, origin).href);
  await expect(actions.getByRole("button", { name: "个人科研佐证", exact: true })).toBeVisible();
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth),
  ).toBe(true);
});

test("离组用户也可访问本人与他人的个人学术成果主页", async ({ context, page }) => {
  const origin = process.env.LABTRACK_PUBLIC_URL!;
  const advisorId = process.env.LABTRACK_ADVISOR_PERSON_ID!;
  const departedId = process.env.LABTRACK_DEPARTED_PERSON_ID!;

  await context.addCookies([
    { name: "labtrack_session", value: process.env.LABTRACK_DEPARTED_SESSION!, url: origin },
  ]);
  await page.goto(new URL("/profile", origin).href);

  const trail = page.getByRole("navigation", { name: "面包屑导航" });
  const current = trail.locator('[aria-current="page"]');
  const nav = page.getByRole("navigation", { name: "主导航" });
  await expect(nav.locator(".mt-nav-item").first()).toHaveText("个人主页");
  await expect(nav.getByText("个人科研佐证", { exact: true })).toHaveCount(0);
  await nav.getByText("个人主页", { exact: true }).click();
  await expect(page).toHaveURL(new URL(`/people/${departedId}/achievements`, origin).href);
  await expect(page.getByRole("heading", { name: "个人主页", exact: true })).toBeVisible();
  await expect(current).toHaveText("个人主页");
  await expect(current.locator("svg.lucide-house")).toBeVisible();
  await expect(page.getByRole("button", { name: "查看档案", exact: true })).toHaveCount(0);
  await expect(page.locator('ol.mt-native-list[aria-label="论文列表"]').getByRole("link", { name: "Advisor Coauthor Only Paper", exact: true })).toBeVisible();
  await page.locator(".mt-page-layout-actions").getByRole("button", { name: "个人科研佐证", exact: true }).click();
  await expect(page).toHaveURL(new URL("/evidence", origin).href);
  await expect(page.getByRole("heading", { name: "个人科研佐证", exact: true })).toBeVisible();

  const peopleRequests: string[] = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (url.pathname === "/api/people" || url.pathname === "/api/directions") {
      peopleRequests.push(url.pathname);
    }
  });
  // Open another person's academic homepage while departed.
  await page.goto(new URL(`/people/${advisorId}/achievements`, origin).href);
  await expect(page.getByRole("heading", { name: "张导师的学术成果", exact: true })).toBeVisible();
  await expect(current).toHaveText("张导师的学术成果");
  await expect(trail.getByRole("link", { name: "我的资料", exact: true })).toBeVisible();
  await expect(current.locator("svg.lucide-house")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "查看档案", exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "个人科研佐证", exact: true })).toHaveCount(0);
  const paperList = page.locator('ol.mt-native-list[aria-label="论文列表"]');
  // Non-coauthored paper is plain text for departed user; coauthored paper becomes link under 所有参与.
  await expect(paperList.getByText("Advisor First Paper", { exact: true })).toBeVisible();
  await expect(paperList.getByRole("link", { name: "Advisor First Paper", exact: true })).toHaveCount(0);
  await page.getByRole("radiogroup", { name: "论文范围" }).getByRole("radio", { name: "所有参与" }).click();
  await expect(paperList.getByRole("link", { name: "Advisor Coauthor Only Paper", exact: true })).toBeVisible();
  // Projects are plain text (not links) for departed user.
  const projectList = page.locator('ol.mt-native-list[aria-label="项目列表"]');
  await expect(projectList.getByText("Advisor Led Shared Project", { exact: true })).toBeVisible();
  await expect(projectList.getByRole("link", { name: "Advisor Led Shared Project", exact: true })).toHaveCount(0);
  // Non-authored book is plain text; authored monograph is a link.
  const bookList = page.locator('ol.mt-native-list[aria-label="著作列表"]');
  await expect(bookList.getByRole("link", { name: "《Advisor Monograph》", exact: true })).toBeVisible();
  await expect(bookList.getByText("《Advisor Textbook》", { exact: true })).toBeVisible();
  await expect(bookList.getByRole("link", { name: "《Advisor Textbook》", exact: true })).toHaveCount(0);
  await expect(bookList.locator("strong")).toHaveText(["已离组成员"]);
  await expect(bookList.getByRole("link", { name: "已离组成员", exact: true })).toHaveAttribute(
    "href",
    `/people/${departedId}/achievements`,
  );
  expect(peopleRequests).toEqual([]);
});
