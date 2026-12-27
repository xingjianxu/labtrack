import { expect, test } from "@playwright/test";

test.use({ launchOptions: { executablePath: process.env.LABTRACK_CHROMIUM } });

for (const timezoneId of ["Asia/Shanghai", "UTC"]) {
  test(`在 ${timezoneId} 查阅消息按北京时间显示，已读只更新本页和计数`, async ({ browser }) => {
    const origin = process.env.LABTRACK_PUBLIC_URL!;
    const context = await browser.newContext({ timezoneId, viewport: { width: 390, height: 844 } });
    try {
      await context.addCookies([{ name: "labtrack_session", value: process.env.LABTRACK_ADVISOR_SESSION!, url: origin }]);
      const page = await context.newPage();
      const reads: URL[] = [];
      page.on("request", (request) => {
        const url = new URL(request.url());
        if (request.method() === "GET" && url.pathname === "/api/notifications") reads.push(url);
      });
      await page.goto(new URL("/notifications", origin).href);
      const messages = page.getByRole("list", { name: "通知", exact: true });
      const rows = messages.getByRole("listitem");
      await expect(rows).toHaveCount(20);
      await expect(rows.first().locator("time")).toHaveText("2100-01-01 00:03");
      await expect(rows.first().locator("time")).toHaveAttribute("title", "2100-01-01 00:03:04 北京时间");
      await expect(rows.first().getByRole("button", { name: "查看任务" })).toHaveCount(0);
      expect(await messages.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
      expect(reads).toHaveLength(1);
      expect(reads[0].searchParams.get("limit")).toBe("20");
      await page.getByRole("button", { name: "下一页" }).click();
      await expect(page.getByText("第 2 页", { exact: true })).toBeVisible();
      await expect(rows.first()).toContainText("通知回归");
      expect(reads[1].searchParams.get("cursor")).toBeTruthy();
      if (timezoneId === "Asia/Shanghai") {
        const before = (await (await page.request.get(new URL("/api/todos", origin).href)).json());
        const write = page.waitForResponse((response) => response.url().endsWith("/read"));
        await rows.first().getByRole("button", { name: "标为已读", exact: true }).click();
        const { unreadCount } = await (await write).json();
        await expect(page.getByText(`${unreadCount} 条未读`, { exact: true })).toBeVisible();
        await expect(rows.first().getByRole("button", { name: "标为已读" })).toHaveCount(0);
        expect(reads).toHaveLength(2);
        await page.getByRole("radio", { name: "未读", exact: true }).click();
        await expect(rows).toHaveCount(20);
        expect(reads.at(-1)?.searchParams.get("unreadOnly")).toBe("true");
        await page.getByRole("button", { name: "全部标为已读" }).click();
        await expect(page.getByText("暂无未读通知", { exact: true })).toBeVisible();
        await expect(page.getByText("0 条未读", { exact: true })).toBeVisible();
        expect(reads).toHaveLength(3);
        expect(await (await page.request.get(new URL("/api/todos", origin).href)).json()).toEqual(before);
      }
    } finally {
      await context.close();
    }
  });
}
