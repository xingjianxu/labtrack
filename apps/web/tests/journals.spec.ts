import {
  expect,
  test as base,
  type Browser,
  type Page,
  type Response,
} from "@playwright/test";

const origin = process.env.LABTRACK_PUBLIC_URL!;
const studentId = process.env.LABTRACK_JOURNAL_STUDENT_ID!;
const peerId = process.env.LABTRACK_JOURNAL_PEER_ID!;
const studentName = "日志学生";
const advisorName = "日志导师";
const editor = (page: Page) => page.locator(".mt-block-editor [contenteditable='true']");

async function asActor(browser: Browser, session: string, use: (page: Page) => Promise<void>) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  try {
    await context.addCookies([{ name: "labtrack_session", value: session, url: origin }]);
    await use(await context.newPage());
  } finally {
    await context.close();
  }
}

const test = base.extend<{ student: Page; advisor: Page; admin: Page }>({
  student: async ({ browser }, use) => asActor(browser, process.env.LABTRACK_JOURNAL_STUDENT_SESSION!, use),
  advisor: async ({ browser }, use) => asActor(browser, process.env.LABTRACK_JOURNAL_ADVISOR_SESSION!, use),
  admin: async ({ browser }, use) => asActor(browser, process.env.LABTRACK_JOURNAL_ADMIN_SESSION!, use),
});

test.use({ launchOptions: { executablePath: process.env.LABTRACK_CHROMIUM } });

function dateOffset(date: string, days: number) {
  const offset = new Date(`${date}T00:00:00Z`);
  offset.setUTCDate(offset.getUTCDate() + days);
  return offset.toISOString().slice(0, 10);
}

function dateHeading(page: Page, date: string) {
  const [, month, day] = date.split("-").map(Number);
  return page.getByRole("heading", { name: new RegExp(`${month}月${day}日`) });
}

function journalApi(date: string) {
  return new URL(`/api/journals/${studentId}/${date}`, origin).href;
}

function waitForWrite(page: Page, url: string, method: "PUT" | "POST" = "PUT") {
  return page.waitForResponse((response) => response.url() === url && response.request().method() === method);
}

async function expectSuccessfulWrite(response: Promise<Response>) {
  expect((await response).status()).toBe(200);
}

async function enterJournals(page: Page) {
  await page.goto(new URL("/", origin).href);
  await page.getByRole("navigation", { name: "主导航" }).getByText("实验日志", { exact: true }).click();
  await expect(page).toHaveURL((url) => url.pathname === "/journals");
  const response = await page.request.get(new URL("/api/journals", origin).href);
  expect(response.status()).toBe(200);
  const { today } = await response.json() as { today: string };
  await expect(dateHeading(page, today)).toBeVisible();
  return today;
}

async function expectJournalLink(page: Page, date: string) {
  await expect(page).toHaveURL((url) => url.pathname === "/journals"
    && url.searchParams.get("studentId") === studentId && url.searchParams.get("date") === date);
  await expect(dateHeading(page, date)).toBeVisible();
}

async function appendToHeading(page: Page, heading: string, suffix: string) {
  await editor(page).getByText(heading, { exact: true }).click();
  await page.keyboard.press("End");
  await page.keyboard.insertText(suffix);
  await expect(editor(page).getByText(heading + suffix, { exact: true })).toBeVisible();
}

async function openNotifications(page: Page, name: string) {
  await page.getByRole("button", { name, exact: true }).click();
  await page.getByRole("menuitem", { name: "个人通知", exact: true }).click();
  await expect(page).toHaveURL((url) => url.pathname === "/notifications");
}

test("学生保存日志并按日期范围检索，导师按日期和按学生读取", async ({ student, advisor }) => {
  const today = await enterJournals(student);
  const yesterday = dateOffset(today, -1);
  const entryUrl = journalApi(today);
  const title = "今日主要内容";
  const keyword = "光谱校准样本";

  await test.step("默认模板可编辑，导师今日总览将模板和空白学生计为未填写", async () => {
    for (const heading of [title, "过程记录", "关键结果"]) {
      await expect(editor(student).getByText(heading, { exact: true })).toBeVisible();
    }
    expect(await enterJournals(advisor)).toBe(today);
    const rows = advisor.getByRole("list", { name: "学生日志列表" });
    await expect(rows.getByRole("listitem").filter({ hasText: studentName })).toContainText("未填写");
    await expect(rows.getByRole("listitem").filter({ hasText: "同组学生" })).toContainText("未填写");
  });

  await test.step("停输三秒自动保存，导师可直接读取", async () => {
    const saved = waitForWrite(student, entryUrl);
    const requestedAt = student.waitForRequest((request) => request.url() === entryUrl && request.method() === "PUT")
      .then(() => Date.now());
    const typedAt = Date.now();
    await appendToHeading(student, title, ` ${keyword}`);
    expect(await requestedAt - typedAt).toBeGreaterThanOrEqual(2_800);
    await expectSuccessfulWrite(saved);
    await expect(student.getByText(/已保存/)).toBeVisible();
    await expect(student.getByRole("button", { name: "发布", exact: true })).toHaveCount(0);

    await advisor.reload();
    await expect(advisor.getByRole("list", { name: "学生日志列表" })
      .getByRole("listitem").filter({ hasText: studentName })).toContainText("已填写");
    await advisor.getByRole("button", { name: `打开${studentName}在${today}的日志详情` }).click();
    await expect(advisor.locator(".mt-block-editor").getByText(`${title} ${keyword}`, { exact: true })).toBeVisible();
    await expect(editor(advisor)).toHaveCount(0);
    await expect(advisor.getByLabel("选择学生")).toBeVisible();
  });

  const revised = `${title} ${keyword}，保留故障期间输入`;
  await test.step("Ctrl+S 立即尝试保存，失败保留输入并可重试", async () => {
    const message = "隔离测试：临时无法保存日志";
    let shouldFail = true;
    await student.route(entryUrl, async (route) => {
      if (shouldFail && route.request().method() === "PUT") {
        await route.fulfill({ status: 503, json: { code: "UNAVAILABLE", message } });
      } else {
        await route.continue();
      }
    });
    await appendToHeading(student, `${title} ${keyword}`, "，保留故障期间输入");
    const failed = waitForWrite(student, entryUrl);
    const pressedAt = Date.now();
    await student.keyboard.press("Control+s");
    expect((await failed).status()).toBe(503);
    expect(Date.now() - pressedAt).toBeLessThan(2_500);
    await expect(student.getByText(/保存失败/).first()).toBeVisible();
    await expect(editor(student).getByText(revised, { exact: true })).toBeVisible();

    shouldFail = false;
    const retried = waitForWrite(student, entryUrl);
    await student.getByRole("button", { name: "重试", exact: true }).click();
    await expectSuccessfulWrite(retried);
    await expect(student.getByText(/已保存/)).toBeVisible();
    await student.unroute(entryUrl);
    await student.reload();
    await expect(editor(student).getByText(revised, { exact: true })).toBeVisible();
  });

  await test.step("切换历史日期，在最近记录与范围搜索中打开持久正文", async () => {
    await student.getByRole("button", { name: "前一天", exact: true }).click();
    await expect(dateHeading(student, yesterday)).toBeVisible();
    await expect(editor(student)).toHaveCount(0);
    const recent = student.getByRole("button", { name: new RegExp(keyword) });
    await expect(recent).toBeVisible();
    await recent.click();
    await expect(dateHeading(student, today)).toBeVisible();
    await student.getByRole("button", { name: "前一天", exact: true }).click();

    await student.getByRole("button", { name: "搜索日志", exact: true }).click();
    const search = student.getByRole("dialog");
    await search.getByLabel("搜索日志正文").fill(keyword);
    const result = search.getByRole("button", { name: new RegExp(`${today}.*${keyword}`) });
    await expect(result).toBeVisible();
    const enteredRange = student.waitForResponse((response) => {
      const url = new URL(response.url());
      return url.pathname === "/api/journals" && url.searchParams.get("from") === yesterday
        && url.searchParams.get("to") === yesterday && url.searchParams.get("q") === keyword;
    });
    await search.getByLabel("起始日期").fill(yesterday);
    await search.getByLabel("结束日期").fill(yesterday);
    expect((await enteredRange).ok()).toBe(true);
    await expect(result).toHaveCount(0);
    await search.getByLabel("结束日期").fill(today);
    await result.click();
    await expect(search).toHaveCount(0);
    await expect(dateHeading(student, today)).toBeVisible();
    await expect(editor(student).getByText(revised, { exact: true })).toBeVisible();
  });
});

test("待办审批、失败时保持编辑、确认锁定并从通知往返留言", async ({ student, advisor }) => {
  test.setTimeout(60_000);
  const today = await enterJournals(student);
  const historicalDate = dateOffset(today, -2);
  const historicalUrl = journalApi(historicalDate);
  const reason = "补录仪器验收数据";
  const body = "补录仪器验收记录";
  const note = "请核对标准曲线 <b>单位</b>";
  const reply = "已核对单位为毫克";

  await test.step("历史空白日志锁定，需要填写理由才能申请", async () => {
    for (const date of [dateOffset(today, -1), historicalDate]) {
      await student.getByRole("button", { name: "前一天", exact: true }).click();
      await expect(dateHeading(student, date)).toBeVisible();
    }
    await expect(editor(student)).toHaveCount(0);
    await student.getByRole("button", { name: "申请修改", exact: true }).click();
    const request = student.getByRole("dialog");
    const submit = request.getByRole("button", { name: "提交申请", exact: true });
    await expect(submit).toBeDisabled();
    await request.getByLabel("申请理由").fill(reason);
    const requested = waitForWrite(student, `${historicalUrl}/requests`, "POST");
    await submit.click();
    await expectSuccessfulWrite(requested);
    await expect(request).toHaveCount(0);
    await expect(student.getByText("待审批", { exact: true }).first()).toBeVisible();
  });

  await test.step("导师从个人通知中的待办进入审批，学生从批准通知进入同一页", async () => {
    await advisor.goto(new URL("/", origin).href);
    await openNotifications(advisor, advisorName);
    await expect(advisor.getByText("待审日志修改", { exact: true })).toBeVisible();
    await expect(advisor.getByRole("button", { name: "查看学位论文", exact: true })).toHaveCount(0);
    const todo = advisor.getByRole("link", { name: new RegExp(studentName) });
    await todo.click();
    await expectJournalLink(advisor, historicalDate);
    await expect(advisor.getByText(reason, { exact: true }).first()).toBeVisible();
    const decided = waitForWrite(advisor, `${historicalUrl}/decision`, "POST");
    await advisor.getByRole("button", { name: "批准", exact: true }).click();
    await expectSuccessfulWrite(decided);
    await expect(advisor.getByRole("button", { name: "批准", exact: true })).toHaveCount(0);

    await openNotifications(student, studentName);
    await expect(student.getByRole("button", { name: "查看学位论文", exact: true })).toHaveCount(0);
    await student.getByRole("button", { name: "查看实验日志", exact: true }).click();
    await expectJournalLink(student, historicalDate);
    await expect(editor(student)).toBeVisible();
  });

  await test.step("结束前二次确认，取消和保存失败都保留编辑，成功后形成 V1", async () => {
    const finish = student.getByRole("button", { name: "结束修改", exact: true });
    const confirm = student.getByRole("dialog").getByRole("button", { name: "确认结束修改", exact: true });
    const finishUrl = `${historicalUrl}/finish`;
    let finishAttempts = 0;
    student.on("request", (request) => {
      if (request.url() === finishUrl && request.method() === "POST") finishAttempts++;
    });
    await finish.click();
    await student.getByRole("dialog").getByRole("button", { name: "继续编辑", exact: true }).click();
    await expect(finish).toBeVisible();
    expect(finishAttempts).toBe(0);

    await student.route(historicalUrl, async (route) => {
      if (route.request().method() === "PUT") {
        await route.fulfill({ status: 503, json: { code: "UNAVAILABLE", message: "隔离测试：结束前保存失败" } });
      } else {
        await route.continue();
      }
    });
    await appendToHeading(student, "关键结果", ` ${body}`);
    await finish.click();
    const failed = waitForWrite(student, historicalUrl);
    await confirm.click();
    expect((await failed).status()).toBe(503);
    await expect(student.getByText(/保存失败/).first()).toBeVisible();
    await expect(editor(student).getByText(`关键结果 ${body}`, { exact: true })).toBeVisible();
    expect(finishAttempts).toBe(0);

    await student.unroute(historicalUrl);
    if (!(await confirm.isVisible())) await finish.click();
    const saved = waitForWrite(student, historicalUrl);
    const finished = waitForWrite(student, finishUrl, "POST");
    await confirm.click();
    await expectSuccessfulWrite(saved);
    await expectSuccessfulWrite(finished);
    expect(finishAttempts).toBe(1);
    await expect(editor(student)).toHaveCount(0);
    await expect(student.getByText("已锁定", { exact: true })).toBeVisible();

    await student.getByRole("button", { name: "修改记录", exact: true }).click();
    const history = student.getByRole("dialog");
    await history.getByRole("button", { name: /^V1(?:\b|$)/ }).click();
    await expect(history.getByText(`关键结果 ${body}`, { exact: true })).toBeVisible();
    await expect(history.getByText(reason, { exact: false })).toBeVisible();
    await expect(history.getByText(advisorName, { exact: false })).toBeVisible();
    await expect(history.getByText("提前结束", { exact: false })).toBeVisible();
    await student.keyboard.press("Escape");
    await expect(history).toHaveCount(0);
  });

  await test.step("已锁定日志允许纯文本留言与针对留言回复，通知跳回历史日期", async () => {
    await advisor.reload();
    await expectJournalLink(advisor, historicalDate);
    await advisor.getByRole("button", { name: "查看留言", exact: true }).click();
    await advisor.getByLabel("留言内容").fill(note);
    const commented = waitForWrite(advisor, `${historicalUrl}/comments`, "POST");
    await advisor.getByRole("button", { name: "发送留言", exact: true }).click();
    await expectSuccessfulWrite(commented);
    await expect(advisor.getByText(note, { exact: true })).toBeVisible();

    await openNotifications(student, studentName);
    await expect(student.getByText(note, { exact: false })).toHaveCount(0);
    await student.getByRole("listitem").filter({ hasText: /留言/ })
      .getByRole("button", { name: "查看实验日志", exact: true }).click();
    await expectJournalLink(student, historicalDate);
    await student.getByRole("button", { name: "查看留言", exact: true }).click();
    await expect(student.getByText(note, { exact: true })).toBeVisible();
    await student.getByRole("button", { name: "回复", exact: true }).click();
    await student.getByLabel("回复内容").fill(reply);
    const replied = waitForWrite(student, `${historicalUrl}/comments`, "POST");
    await student.getByRole("button", { name: "发送回复", exact: true }).click();
    await expectSuccessfulWrite(replied);
    expect((await replied).request().postDataJSON().replyTo).toMatch(/^[\da-f-]{36}$/i);
    await expect(student.getByText(reply, { exact: true })).toBeVisible();

    await openNotifications(advisor, advisorName);
    await expect(advisor.getByText(reply, { exact: false })).toHaveCount(0);
    await advisor.getByRole("listitem").filter({ hasText: /回复/ })
      .getByRole("button", { name: "查看实验日志", exact: true }).click();
    await expectJournalLink(advisor, historicalDate);
    await expect(advisor.getByText(reply, { exact: true })).toBeVisible();
  });
});

test("手机可切换日期，迟到的详情响应不会覆盖当前页", async ({ student }) => {
  await student.setViewportSize({ width: 390, height: 844 });
  const list = await student.request.get(new URL("/api/journals", origin).href);
  expect(list.status()).toBe(200);
  const { today } = await list.json() as { today: string };
  const earlier = dateOffset(today, -1);
  await student.goto(new URL("/journals", origin).href);
  await expect(dateHeading(student, today)).toBeVisible();
  const openCalendar = student.getByRole("button", { name: "日历", exact: true });
  await expect(openCalendar).toBeInViewport();
  await openCalendar.click();
  const grid = student.getByRole("grid");
  await expect(grid).toBeVisible();
  await expect(grid.getByRole("button", { name: today, exact: true })).toBeInViewport();
  await expect.poll(() => student.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);

  let release!: () => void;
  const delay = new Promise<void>((resolve) => { release = resolve; });
  let handled!: () => void;
  const handledResponse = new Promise<void>((resolve) => { handled = resolve; });
  const delayedPath = journalApi(earlier);
  const settled = new Promise<void>((resolve) => {
    student.on("requestfinished", (request) => { if (request.url() === delayedPath) resolve(); });
    student.on("requestfailed", (request) => { if (request.url() === delayedPath) resolve(); });
  });
  await student.route(delayedPath, async (route) => {
    try {
      const response = await route.fetch();
      await delay;
      await route.fulfill({ response });
    } finally {
      handled();
    }
  }, { times: 1 });

  try {
    if (earlier.slice(0, 7) !== today.slice(0, 7)) {
      await student.getByRole("button", { name: "上个月", exact: true }).click();
    }
    const requested = student.waitForRequest((request) => request.url() === delayedPath);
    await grid.getByRole("button", { name: earlier, exact: true }).click();
    await requested;
    if (!(await grid.isVisible())) await openCalendar.click();
    await student.getByRole("button", { name: "今天", exact: true }).click();
    await expect(dateHeading(student, today)).toBeVisible();
    await expect(editor(student)).toBeVisible();
  } finally {
    release();
  }
  await handledResponse;
  await settled;
  await student.evaluate(() => new Promise<void>((resolve) => {
    requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
  }));
  await expect(dateHeading(student, today)).toBeVisible();
  await expect(editor(student)).toBeVisible();
});

test("纯管理员无日志入口，学生直链不能读取其他学生", async ({ admin, student }) => {
  await admin.goto(new URL("/", origin).href);
  const navigation = admin.getByRole("navigation", { name: "主导航" });
  await expect(navigation).toBeVisible();
  await expect(navigation.getByText("实验日志", { exact: true })).toHaveCount(0);
  await admin.goto(new URL("/journals", origin).href);
  await expect(admin.getByText("无权访问", { exact: false }).first()).toBeVisible();
  await expect(editor(admin)).toHaveCount(0);

  const today = await enterJournals(student);
  const foreign = new URL(`/journals?studentId=${peerId}&date=${today}`, origin);
  await student.goto(foreign.href);
  await expect(student.getByText("同组学生", { exact: true })).toHaveCount(0);
  const response = await student.request.get(new URL(`/api/journals/${peerId}/${today}`, origin).href);
  expect(response.status()).toBe(404);
});
