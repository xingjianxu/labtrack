import { expect, test } from "@playwright/test";

test.use({ launchOptions: { executablePath: process.env.LABTRACK_CHROMIUM } });

test("会话加载后进入名册，侧栏导航支持前进、后退和刷新", async ({ context, page }) => {
  const origin = process.env.LABTRACK_PUBLIC_URL!;
  await context.addCookies([{ name: "labtrack_session", value: process.env.LABTRACK_BROWSER_SESSION!, url: origin }]);
  await page.goto(origin);
  const trail = page.getByRole("navigation", { name: "面包屑导航" });
  await expect(page).toHaveURL(new URL("/people", origin).href);
  await expect(trail).toContainText("成员名册");

  const footer = page.locator(".lt-app-sider > .mt-scroll-layout-footer");
  const runtime = footer.getByTestId("runtime-version");
  await expect(runtime.getByTitle("服务正常")).toHaveText(/^[a-f0-9]{12}$/);

  await page.getByRole("navigation", { name: "主导航" }).getByText("团队 Wiki", { exact: true }).click();
  await expect(trail).toContainText("团队 Wiki");
  await page.goBack();
  await expect(trail).toContainText("成员名册");
  await page.goForward();
  await page.reload();
  await expect(trail).toContainText("团队 Wiki");

  for (const path of ["/tasks/bad", "/tasks/%"]) {
    await page.goto(new URL(path, origin).href);
    await expect(page).toHaveURL(new URL(path, origin).href);
    await expect(page.getByRole("heading", { name: "成员名册", exact: true })).toBeVisible();
  }

  await page.setViewportSize({ width: 320, height: 640 });
  await expect(runtime).toBeHidden();
  await footer.getByRole("button", { name: "展开侧边栏" }).click();
  await expect(footer).toHaveCSS("padding-inline-start", "4px");
  await expect(runtime.getByTitle("服务正常")).toBeInViewport({ ratio: 1 });
  await footer.getByRole("button", { name: "收起侧边栏" }).click();
  await expect(runtime).toBeHidden();
});

test("匿名访问普通详情跳转登录，备份深链接保留原地址", async ({ page }) => {
  const origin = process.env.LABTRACK_PUBLIC_URL!;
  for (const path of ["/people", "/tasks/%"]) {
    await page.goto(new URL(path, origin).href);
    await expect(page).toHaveURL(new URL("/login", origin).href);
  }
  const backup = new URL("/backups/jobs/00000000-0000-4000-8000-000000000001", origin).href;
  await page.goto(backup);
  await expect(page.getByRole("button", { name: "登录", exact: true })).toBeVisible();
  await expect(page).toHaveURL(backup);
});
