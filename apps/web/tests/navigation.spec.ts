import { expect, test } from "@playwright/test";

test.use({ launchOptions: { executablePath: process.env.LABTRACK_CHROMIUM } });

test("会话加载后进入学生名册，侧栏导航与系统管理分组支持前进、后退和刷新", async ({ context, page }) => {
  const origin = process.env.LABTRACK_PUBLIC_URL!;
  await context.addCookies([{ name: "labtrack_session", value: process.env.LABTRACK_BROWSER_SESSION!, url: origin }]);
  await page.goto(origin);
  const trail = page.getByRole("navigation", { name: "面包屑导航" });
  const nav = page.getByRole("navigation", { name: "主导航" });
  await expect(page).toHaveURL(new URL("/students", origin).href);
  await expect(trail).toContainText("学生名册");
  await expect(nav.getByText("系统管理", { exact: true })).toBeVisible();
  await expect(nav.getByText("用户管理", { exact: true })).toBeVisible();
  await expect(nav.getByText("登录与操作日志", { exact: true })).toBeVisible();
  await expect(nav.getByText("备份与恢复", { exact: true })).toBeVisible();
  await expect(nav.getByRole("button", { name: "任务", exact: true })).toBeVisible();
  await expect(nav.getByRole("button", { name: "课题与任务", exact: true })).toHaveCount(0);
  await expect(nav.getByRole("button", { name: "过程记录", exact: true })).toHaveCount(0);

  const footer = page.locator(".lt-app-sider > .mt-scroll-layout-footer");
  const runtime = footer.getByTestId("runtime-version");
  await expect(runtime.getByTitle("服务正常")).toHaveText(/^[a-f0-9]{12}$/);

  await nav.getByText("用户管理", { exact: true }).click();
  await expect(page).toHaveURL(new URL("/people", origin).href);
  await expect(trail).toContainText("用户管理");
  await expect(page.getByRole("heading", { name: "用户管理", exact: true })).toBeVisible();

  await nav.getByText("团队 Wiki", { exact: true }).click();
  await expect(trail).toContainText("团队 Wiki");
  await page.goBack();
  await expect(trail).toContainText("用户管理");
  await page.goBack();
  await expect(trail).toContainText("学生名册");
  await page.goForward();
  await page.goForward();
  await page.reload();
  await expect(trail).toContainText("团队 Wiki");

  for (const path of ["/not-a-route", "/no-such-page.html", "/tasks/bad", "/tasks/%"]) {
    await page.goto(new URL(path, origin).href);
    await expect(page).toHaveURL(new URL(path, origin).href);
    await expect(page.getByRole("main").getByRole("status")).toContainText("找不到页面");
    await expect(page.getByRole("link", { name: "返回首页" })).toHaveAttribute("href", "/students");
  }

  await page.setViewportSize({ width: 320, height: 640 });
  await expect(runtime).toBeHidden();
  await footer.getByRole("button", { name: "展开侧边栏" }).click();
  await expect(footer).toHaveCSS("padding-inline-start", "4px");
  await expect(runtime.getByTitle("服务正常")).toBeInViewport({ ratio: 1 });
  await footer.getByRole("button", { name: "收起侧边栏" }).click();
  await expect(runtime).toBeHidden();
});

test("非管理员侧栏不显示系统管理模块，直达管理页面显示权限提示", async ({ context, page }) => {
  const origin = process.env.LABTRACK_PUBLIC_URL!;
  await context.addCookies([{ name: "labtrack_session", value: process.env.LABTRACK_STUDENT_SESSION!, url: origin }]);
  await page.goto(origin);

  const nav = page.getByRole("navigation", { name: "主导航" });
  await expect(page).toHaveURL(new URL("/students", origin).href);
  await expect(nav.getByText("学生名册", { exact: true })).toBeVisible();
  await expect(nav.getByText("系统管理", { exact: true })).toHaveCount(0);
  await expect(nav.getByText("用户管理", { exact: true })).toHaveCount(0);
  await expect(nav.getByText("登录与操作日志", { exact: true })).toHaveCount(0);
  await expect(nav.getByText("备份与恢复", { exact: true })).toHaveCount(0);

  const topicsTasks = nav.getByRole("button", { name: "课题与任务", exact: true });
  const records = nav.getByRole("button", { name: "过程记录", exact: true });
  const meetings = nav.getByRole("button", { name: "组会汇报", exact: true });
  await expect(topicsTasks).toHaveAttribute("aria-expanded", "false");
  await expect(records).toHaveAttribute("aria-expanded", "false");
  await expect(meetings).toHaveAttribute("aria-expanded", "true");

  await topicsTasks.click();
  await expect(topicsTasks).toHaveAttribute("aria-expanded", "true");
  await nav.getByRole("button", { name: "研究课题", exact: true }).click();
  await expect(page).toHaveURL(new URL("/topics", origin).href);

  await page.goto(new URL("/journals", origin).href);
  await expect(records).toHaveAttribute("aria-expanded", "true");
  await expect(topicsTasks).toHaveAttribute("aria-expanded", "false");

  const footer = page.locator(".lt-app-sider > .mt-scroll-layout-footer");
  await footer.getByRole("button", { name: "收起侧边栏" }).click();
  await expect(page.locator(".lt-app-sider")).toHaveAttribute("data-collapsed", "true");
  await expect(records.locator(".mt-nav-submenu-label-active")).toHaveCount(1);
  await topicsTasks.click();
  await page.locator(".mt-nav-submenu-popup").getByRole("button", { name: "任务", exact: true }).click();
  await expect(page).toHaveURL(new URL("/tasks", origin).href);
  await expect(topicsTasks.locator(".mt-nav-submenu-label-active")).toHaveCount(1);
  await footer.getByRole("button", { name: "展开侧边栏" }).click();

  await page.goto(new URL("/people", origin).href);
  await expect(page.getByRole("alert")).toContainText("当前身份无权访问此页面");
  await expect(page.getByRole("heading", { name: "用户管理", exact: true })).toHaveCount(0);

  await page.goto(new URL("/audit", origin).href);
  await expect(page.getByRole("alert")).toContainText("当前身份无权访问此页面");
  await expect(page.getByRole("heading", { name: "登录与操作日志", exact: true })).toHaveCount(0);
});

test("匿名访问普通详情跳转登录，备份深链接保留原地址", async ({ page }) => {
  const origin = process.env.LABTRACK_PUBLIC_URL!;
  for (const path of ["/students", "/people", "/tasks/%"]) {
    await page.goto(new URL(path, origin).href);
    await expect(page).toHaveURL(new URL("/login", origin).href);
  }
  const backup = new URL("/backups/jobs/00000000-0000-4000-8000-000000000001", origin).href;
  await page.goto(backup);
  await expect(page.getByRole("button", { name: "登录", exact: true })).toBeVisible();
  await expect(page).toHaveURL(backup);
});


test("离组成员通过个人首页进入，未知链接与权限受限有独立反馈", async ({ context, page }) => {
  const origin = process.env.LABTRACK_PUBLIC_URL!;
  await context.addCookies([{ name: "labtrack_session", value: process.env.LABTRACK_DEPARTED_SESSION!, url: origin }]);
  await page.goto(origin);
  await expect(page).toHaveURL(new URL("/profile", origin).href);
  await page.goto(new URL("/audit", origin).href);
  await expect(page.getByRole("alert")).toContainText("当前身份无权访问此页面");
  await page.goto(new URL("/no-such-page", origin).href);
  await expect(page.getByRole("main").getByRole("status")).toContainText("找不到页面");
  const home = page.getByRole("link", { name: "返回首页" });
  await expect(home).toHaveAttribute("href", "/profile");
  await home.click();
  await expect(page).toHaveURL(new URL("/profile", origin).href);
});

test("诊断失败单独重试，受保护深链接在匿名时不请求编辑资源", async ({ page }) => {
  const origin = process.env.LABTRACK_PUBLIC_URL!;
  let releaseHealth!: () => void;
  const healthDelayed = new Promise<void>((resolve) => { releaseHealth = resolve; });
  const scripts: string[] = [];
  page.on("request", (request) => {
    if (request.resourceType() === "script") scripts.push(new URL(request.url()).pathname);
  });
  await page.route("**/api/health", async (route) => {
    await healthDelayed;
    await route.abort();
  });
  await page.goto(new URL("/wiki/pages/00000000-0000-4000-8000-000000000001/edit", origin).href);
  await expect(page).toHaveURL(new URL("/login", origin).href);
  await expect(page.getByRole("textbox", { name: "登录邮箱" })).toBeVisible();
  await expect(page.getByTestId("runtime-version")).toContainText("检查中");
  expect(scripts.some((path) => /WikiPage|WikiDirectory|StudentsPage|styles-/.test(path))).toBe(false);
  releaseHealth();
  await expect(page.getByTestId("runtime-version")).toContainText("无法连接诊断接口");
  await page.unroute("**/api/health");
  await page.getByRole("button", { name: "重试诊断" }).click();
  await expect(page.getByTestId("runtime-version")).toContainText("服务正常");
  let releaseSession!: () => void;
  const sessionDelayed = new Promise<void>((resolve) => { releaseSession = resolve; });
  await page.route("**/api/session", async (route) => {
    if (route.request().method() === "POST") {
      await route.continue();
      return;
    }
    await sessionDelayed;
    await route.fulfill({ status: 401, json: { code: "UNAUTHENTICATED", message: "请先登录" } });
  });
  const staleSession = page.waitForRequest((request) => request.url().endsWith("/api/session") && request.method() === "GET");
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await staleSession;
  await page.getByRole("textbox", { name: "登录邮箱" }).fill("student-route@example.test");
  await page.locator('input[name="password"]').fill("browser-fixture-passphrase");
  await page.getByRole("button", { name: "登录", exact: true }).click();
  await expect(page).toHaveURL(new URL("/students", origin).href);
  await expect(page.getByRole("heading", { name: "学生名册" })).toBeVisible();
  expect(scripts.some((path) => path.includes("StudentsPage-"))).toBe(true);
  const staleResponse = page.waitForResponse((response) => response.url().endsWith("/api/session") && response.status() === 401);
  releaseSession();
  await staleResponse;
  await page.unroute("**/api/session");
  await expect(page).toHaveURL(new URL("/students", origin).href);
});

test("会话错误不会打开登录或受保护页面，重试后恢复", async ({ page }) => {
  const origin = process.env.LABTRACK_PUBLIC_URL!;
  await page.route("**/api/session", (route) => route.fulfill({
    status: 503, json: { code: "DATABASE_UNAVAILABLE", message: "数据库暂不可用" },
  }), { times: 1 });
  await page.goto(new URL("/login", origin).href);
  await expect(page.getByRole("status")).toContainText("数据库暂不可用");
  await expect(page.getByRole("textbox", { name: "登录邮箱" })).toHaveCount(0);
  await page.getByRole("button", { name: "重试会话" }).click();
  await expect(page.getByRole("textbox", { name: "登录邮箱" })).toBeVisible();
});

test("部署后旧页面缺少路由资源时等待用户手动刷新", async ({ context, page }) => {
  const origin = process.env.LABTRACK_PUBLIC_URL!;
  await context.addCookies([{ name: "labtrack_session", value: process.env.LABTRACK_BROWSER_SESSION!, url: origin }]);
  await page.goto(new URL("/students", origin).href);
  await expect(page.getByRole("heading", { name: "学生名册" })).toBeVisible();
  await page.route("**/assets/AuditPage-*.js", (route) => route.fulfill({ status: 404 }));
  const documents: string[] = [];
  page.on("request", (request) => {
    if (request.resourceType() === "document") documents.push(request.url());
  });
  await page.getByRole("navigation", { name: "主导航" }).getByText("登录与操作日志").click();
  await expect(page.getByRole("alert")).toContainText("页面资源加载失败");
  expect(documents).toHaveLength(0);
  await page.unroute("**/assets/AuditPage-*.js");
  await page.getByRole("button", { name: "刷新页面" }).click();
  await expect(page.getByRole("heading", { name: "登录与操作日志" })).toBeVisible();
  expect(documents).toEqual([new URL("/audit", origin).href]);
});

test("站内项目链接保留原生新标签行为，普通点击和后退沿用文档", async ({ context, page }) => {
  const origin = process.env.LABTRACK_PUBLIC_URL!;
  await context.addCookies([{ name: "labtrack_session", value: process.env.LABTRACK_BROWSER_SESSION!, url: origin }]);
  await page.goto(new URL("/projects", origin).href);
  const link = page.getByRole("link", { name: "Ledger project 01", exact: true });
  const href = await link.getAttribute("href");
  const newTab = context.waitForEvent("page");
  await link.click({ modifiers: ["Control"] });
  const tab = await newTab;
  await expect(tab).toHaveURL(new URL(href!, origin).href);
  await tab.close();
  const requests: string[] = [];
  page.on("request", (request) => {
    if (request.resourceType() === "document") requests.push(request.url());
  });
  await link.click();
  await expect(page.getByRole("heading", { name: "Ledger project 01" })).toBeVisible();
  await page.goBack();
  await expect(link).toBeVisible();
  expect(requests).toHaveLength(0);
});


test("管理员代办时系统管理深链接按有效身份拒绝", async ({ context, page }) => {
  const origin = process.env.LABTRACK_PUBLIC_URL!;
  await context.addCookies([{ name: "labtrack_session", value: process.env.LABTRACK_BROWSER_SESSION!, url: origin }]);
  const response = await page.request.post(new URL("/api/session/impersonation", origin).href, {
    headers: { Origin: new URL(origin).origin },
    data: { targetAccountId: process.env.LABTRACK_STUDENT_ACCOUNT_ID! },
  });
  expect(response.ok()).toBe(true);
  try {
    await page.goto(new URL("/audit", origin).href);
    await expect(page.getByRole("status").getByText("正在代办", { exact: false })).toBeVisible();
    await expect(page.getByRole("alert")).toContainText("当前身份无权访问此页面");
    await expect(page.getByRole("navigation", { name: "主导航" }).getByText("系统管理", { exact: true })).toHaveCount(0);
  } finally {
    await page.request.delete(new URL("/api/session/impersonation", origin).href, {
      headers: { Origin: new URL(origin).origin },
    });
  }
});
