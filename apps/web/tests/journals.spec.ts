import {
  expect,
  test as base,
  type APIResponse,
  type Browser,
  type Page,
  type Response,
} from "@playwright/test";

const origin = process.env.LABTRACK_PUBLIC_URL!;
const studentId = process.env.LABTRACK_JOURNAL_STUDENT_ID!;
const peerId = process.env.LABTRACK_JOURNAL_PEER_ID!;
const mobileId = process.env.LABTRACK_JOURNAL_MOBILE_ID!;
const sessionStudentId = process.env.LABTRACK_JOURNAL_SESSION_STUDENT_ID!;
const switcherId = process.env.LABTRACK_JOURNAL_SWITCHER_ID!;
const studentName = "日志学生";
const advisorName = "日志导师";
const sessionStudentName = "会话学生";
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

const test = base.extend<{
  student: Page; advisor: Page; admin: Page; mobile: Page; sessionStudent: Page; switcher: Page;
}>({
  student: async ({ browser }, use) => asActor(browser, process.env.LABTRACK_JOURNAL_STUDENT_SESSION!, use),
  advisor: async ({ browser }, use) => asActor(browser, process.env.LABTRACK_JOURNAL_ADVISOR_SESSION!, use),
  admin: async ({ browser }, use) => asActor(browser, process.env.LABTRACK_JOURNAL_ADMIN_SESSION!, use),
  mobile: async ({ browser }, use) => asActor(browser, process.env.LABTRACK_JOURNAL_MOBILE_SESSION!, use),
  sessionStudent: async ({ browser }, use) => asActor(browser, process.env.LABTRACK_JOURNAL_SESSION_STUDENT_SESSION!, use),
  switcher: async ({ browser }, use) => asActor(browser, process.env.LABTRACK_JOURNAL_SWITCHER_SESSION!, use),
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

function journalApi(date: string, personId = studentId) {
  return new URL(`/api/journals/${personId}/${date}`, origin).href;
}

type PersistedJournal = { revision: number; filled: boolean; blocks: unknown[]; requests: { id: string }[] };

async function readJournal(response: Promise<APIResponse>): Promise<PersistedJournal> {
  const received = await response;
  expect(received.status()).toBe(200);
  return received.json();
}

function waitForWrite(page: Page, url: string, method: "PUT" | "POST" = "PUT") {
  return page.waitForResponse((response) => response.url() === url && response.request().method() === method);
}

async function expectSuccessfulWrite(response: Promise<Response>) {
  expect((await response).status()).toBe(200);
}

async function pauseClock(page: Page) {
  await page.clock.pauseAt(await page.evaluate(() => Date.now() + 1_000));
}

async function enterJournals(page: Page, entry = "/") {
  await page.goto(new URL(entry, origin).href);
  const nav = page.getByRole("navigation", { name: "主导航" });
  const records = nav.getByRole("button", { name: "过程记录", exact: true });
  await records.waitFor();
  if ((await records.getAttribute("aria-expanded")) !== "true") {
    await records.click();
  }
  await nav.getByRole("button", { name: "实验日志", exact: true }).click();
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

async function appendToText(page: Page, text: string, suffix: string) {
  await editor(page).getByText(text, { exact: true }).click();
  await page.keyboard.press("End");
  await page.keyboard.insertText(suffix);
  await expect(editor(page).getByText(text + suffix, { exact: true })).toBeVisible();
}

async function openNotifications(page: Page, name: string) {
  await page.getByRole("button", { name, exact: true }).click();
  await page.getByRole("menuitem", { name: "个人通知", exact: true }).click();
  await expect(page).toHaveURL((url) => url.pathname === "/notifications");
}

async function insertMedia(page: Page, heading: string, media: "图片" | "附件", url: string, label: string) {
  await editor(page).getByText(heading, { exact: true }).click();
  await page.keyboard.press("End");
  await page.keyboard.press("Enter");
  await page.keyboard.type("/");
  await page.getByRole("listbox", { name: "插入块" }).getByRole("option", { name: media, exact: true }).click();
  const settings = page.getByRole("group", { name: `${media}设置` });
  await settings.getByLabel(`${media}地址`).fill(url);
  await settings.getByLabel(media === "图片" ? "替代文本" : "附件名称").fill(label);
  await settings.getByRole("button", { name: `应用${media}`, exact: true }).click();
  await expect(settings).toHaveCount(0);
}

test("学生保存日志并按日期范围检索，导师按日期和按学生读取", async ({ student, advisor }) => {
  test.setTimeout(60_000);
  await student.clock.install();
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

  await test.step("连续输入会重新计算停输三秒，期间无写入，导师随后可直接读取", async () => {
    const sentBlocks: unknown[] = [];
    student.on("request", (request) => {
      if (request.url() === entryUrl && request.method() === "PUT") sentBlocks.push(request.postDataJSON().blocks);
    });
    await pauseClock(student);
    try {
      await appendToText(student, title, " 光谱");
      await student.clock.runFor(1_500);
      expect(sentBlocks).toHaveLength(0);
      await appendToText(student, `${title} 光谱`, "校准样本");
      await student.clock.runFor(2_850);
      expect((await readJournal(student.request.get(entryUrl))).filled).toBe(false);
      expect(sentBlocks).toHaveLength(0);

      const saved = waitForWrite(student, entryUrl);
      await student.clock.runFor(300);
      await expect.poll(() => sentBlocks.length).toBe(1);
      expect(JSON.stringify(sentBlocks[0])).toContain(keyword);
      await expectSuccessfulWrite(saved);
    } finally {
      await student.clock.resume();
    }
    await expect(student.getByText(/已保存/)).toBeVisible();
    await expect(student.getByRole("button", { name: "发布", exact: true })).toHaveCount(0);

    await advisor.reload();
    await expect(advisor.getByRole("list", { name: "学生日志列表" })
      .getByRole("listitem").filter({ hasText: studentName })).toContainText("已填写");
    await advisor.getByRole("button", { name: `打开${studentName}在${today}的日志详情` }).click();
    await expect(advisor.locator(".mt-block-editor").getByText(`${title} ${keyword}`, { exact: true })).toBeVisible();
    await expect(editor(advisor)).toHaveCount(0);
    const choose = advisor.getByRole("combobox", { name: "选择学生" });
    await choose.fill("同组学生");
    await advisor.getByRole("option", { name: "同组学生", exact: true }).click();
    await expect(dateHeading(advisor, today)).toContainText("同组学生");
    await expect(advisor.locator(".mt-block-editor")).toHaveCount(0);
    await choose.fill(studentName);
    await advisor.getByRole("option", { name: studentName, exact: true }).click();
    await expectJournalLink(advisor, today);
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
    await pauseClock(student);
    try {
      await appendToText(student, `${title} ${keyword}`, "，保留故障期间输入");
      const failed = waitForWrite(student, entryUrl);
      await student.keyboard.press("Control+s");
      expect((await failed).status()).toBe(503);
      await expect(student.getByText(/保存失败/).first()).toBeVisible();
      await expect(editor(student).getByText(revised, { exact: true })).toBeVisible();

      shouldFail = false;
      const retried = waitForWrite(student, entryUrl);
      await student.getByRole("button", { name: "重试", exact: true }).click();
      await expectSuccessfulWrite(retried);
      await expect(student.getByText(/已保存/)).toBeVisible();
    } finally {
      await student.clock.resume();
    }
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
    const dateButton = student.getByRole("button", { name: today, exact: true });
    const result = search.getByRole("listitem").filter({ has: dateButton });
    await expect(result).toContainText(keyword);
    const enteredRange = student.waitForResponse((response) => {
      const url = new URL(response.url());
      return url.pathname === "/api/journals" && url.searchParams.get("from") === yesterday
        && url.searchParams.get("to") === yesterday && url.searchParams.get("q") === keyword;
    });
    const start = search.getByRole("combobox", { name: "起始日期" });
    const end = search.getByRole("combobox", { name: "结束日期" });
    await start.fill(yesterday);
    await start.press("Enter");
    await end.fill(yesterday);
    await end.press("Enter");
    expect((await enteredRange).ok()).toBe(true);
    await expect(result).toHaveCount(0);
    await end.fill(today);
    await end.press("Enter");
    await result.getByRole("button", { name: today, exact: true }).click();
    await expect(search).toHaveCount(0);
    await expect(dateHeading(student, today)).toBeVisible();
    await expect(editor(student).getByText(revised, { exact: true })).toBeVisible();
  });

  await test.step("用块编辑器插入图片和附件链接，导师只读页面可回看", async () => {
    const imageUrl = new URL("/journal-browser-spectrum.png", origin).href;
    const fileUrl = new URL("/journal-browser-measurements.csv", origin).href;
    const imageLabel = "样本光谱图";
    const fileLabel = "光谱数据附件";
    for (const page of [student, advisor]) {
      await page.route(imageUrl, (route) => route.fulfill({
        contentType: "image/png",
        body: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGOwyFgBAAIkAUk4MMtNAAAAAElFTkSuQmCC", "base64"),
      }));
    }
    await pauseClock(student);
    try {
      await insertMedia(student, "关键结果", "图片", imageUrl, imageLabel);
      await insertMedia(student, "过程记录", "附件", fileUrl, fileLabel);
      await expect(student.getByRole("link", { name: fileLabel })).toHaveAttribute("href", fileUrl);
      const saved = waitForWrite(student, entryUrl);
      await student.keyboard.press("Control+s");
      await expectSuccessfulWrite(saved);
    } finally {
      await student.clock.resume();
    }
    await advisor.reload();
    const image = advisor.getByRole("img", { name: imageLabel });
    await expect(image).toHaveAttribute("src", imageUrl);
    await image.scrollIntoViewIfNeeded();
    await expect.poll(() => image.evaluate((element: HTMLImageElement) => element.naturalWidth)).toBe(1);
    await expect(advisor.getByRole("link", { name: fileLabel })).toHaveAttribute("href", fileUrl);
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
    const todo = advisor.getByRole("link", { name: `${historicalDate} 实验日志`, exact: true });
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
    await appendToText(student, "关键结果", ` ${body}`);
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
    await student.getByRole("list", { name: "通知", exact: true })
      .getByRole("listitem").filter({ hasText: "实验日志收到新留言" })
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
    await advisor.getByRole("list", { name: "通知", exact: true })
      .getByRole("listitem").filter({ hasText: "实验日志收到新回复" })
      .getByRole("button", { name: "查看实验日志", exact: true }).click();
    await expectJournalLink(advisor, historicalDate);
    await expect(advisor.getByText(reply, { exact: true })).toBeVisible();
  });
});

test("手机切换日期保留未保存的正文，迟到的历史详情不会覆盖当前页", async ({ mobile, advisor }) => {
  await mobile.setViewportSize({ width: 390, height: 844 });
  await mobile.clock.install();
  const list = await mobile.request.get(new URL("/api/journals", origin).href);
  expect(list.status()).toBe(200);
  const { today } = await list.json() as { today: string };
  const earlier = dateOffset(today, -1);
  const earlierUrl = journalApi(earlier, mobileId);
  const todayUrl = journalApi(today, mobileId);
  const earlierBody = "过往日期的独立样本";
  const todayBody = "当日的独立样本";
  const unsaved = "，切换日期前写下的数据";
  const headers = { Origin: new URL(origin).origin };

  const approval = await readJournal(mobile.request.post(`${earlierUrl}/requests`, {
    headers, data: { reason: "准备窄屏回归的历史样本" },
  }));
  const approved = await readJournal(advisor.request.post(`${earlierUrl}/decision`, {
    headers, data: { requestId: approval.requests[0].id, approve: true },
  }));
  const older = await readJournal(mobile.request.put(earlierUrl, {
    headers, data: {
      revision: approved.revision,
      blocks: [{ type: "paragraph", content: [{ type: "text", text: earlierBody }] }],
    },
  }));
  await readJournal(mobile.request.post(`${earlierUrl}/finish`, { headers, data: { revision: older.revision } }));
  const before = await readJournal(mobile.request.get(todayUrl));
  await readJournal(mobile.request.put(todayUrl, {
    headers, data: {
      revision: before.revision,
      blocks: [{ type: "paragraph", content: [{ type: "text", text: todayBody }] }],
    },
  }));

  await mobile.goto(new URL("/journals", origin).href);
  await expect(dateHeading(mobile, today)).toBeVisible();
  await expect(editor(mobile).getByText(todayBody, { exact: true })).toBeVisible();
  const openCalendar = mobile.getByRole("button", { name: "日历", exact: true });
  await expect(openCalendar).toBeInViewport();
  await openCalendar.click();
  const grid = mobile.getByRole("grid");
  await expect(grid).toBeVisible();
  await expect(grid.getByRole("button", { name: today, exact: true })).toBeInViewport();
  await expect.poll(() => mobile.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await pauseClock(mobile);
  try {
    await appendToText(mobile, todayBody, unsaved);
    const current = await readJournal(mobile.request.get(todayUrl));
    expect(JSON.stringify(current.blocks)).not.toContain(unsaved);
  } finally {
    await mobile.clock.resume();
  }

  let release!: () => void;
  const delay = new Promise<void>((resolve) => { release = resolve; });
  let handled!: () => void;
  const handledResponse = new Promise<void>((resolve) => { handled = resolve; });
  const settled = new Promise<void>((resolve) => {
    mobile.on("requestfinished", (request) => { if (request.url() === earlierUrl) resolve(); });
    mobile.on("requestfailed", (request) => { if (request.url() === earlierUrl) resolve(); });
  });
  await mobile.route(earlierUrl, async (route) => {
    try {
      const response = await route.fetch();
      expect(JSON.stringify((await response.json()).blocks)).toContain(earlierBody);
      await delay;
      await route.fulfill({ response });
    } finally {
      handled();
    }
  }, { times: 1 });

  try {
    if (earlier.slice(0, 7) !== today.slice(0, 7)) {
      await mobile.getByRole("button", { name: "上个月", exact: true }).click();
    }
    const requested = mobile.waitForRequest((request) => request.url() === earlierUrl);
    await grid.getByRole("button", { name: earlier, exact: true }).click();
    await requested;
    if (!(await grid.isVisible())) await openCalendar.click();
    await mobile.getByRole("button", { name: "今天", exact: true }).click();
    await expect(dateHeading(mobile, today)).toBeVisible();
    await expect(editor(mobile).getByText(todayBody + unsaved, { exact: true })).toBeVisible();
  } finally {
    release();
  }
  await handledResponse;
  await settled;
  await mobile.evaluate(() => new Promise<void>((resolve) => {
    requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
  }));
  await expect(dateHeading(mobile, today)).toBeVisible();
  await expect(editor(mobile).getByText(todayBody + unsaved, { exact: true })).toBeVisible();
  await expect(mobile.locator(".mt-block-editor").getByText(earlierBody, { exact: true })).toHaveCount(0);

  await mobile.reload();
  await expect(editor(mobile).getByText(todayBody + unsaved, { exact: true })).toBeVisible();
  const prior = await readJournal(mobile.request.get(earlierUrl));
  expect(JSON.stringify(prior.blocks)).toContain(earlierBody);
  expect(JSON.stringify(prior.blocks)).not.toContain(unsaved);
});

test("纯管理员无日志入口，学生直链不能读取其他学生", async ({ admin, student }) => {
  await admin.goto(new URL("/", origin).href);
  const navigation = admin.getByRole("navigation", { name: "主导航" });
  await expect(navigation).toBeVisible();
  await expect(navigation.getByText("实验日志", { exact: true })).toHaveCount(0);
  await admin.goto(new URL("/journals", origin).href);
  await expect(admin.getByText("仅在组学生和导师可使用实验日志", { exact: true })).toBeVisible();
  await expect(editor(admin)).toHaveCount(0);

  const today = await enterJournals(student);
  const foreign = new URL(`/journals?studentId=${peerId}&date=${today}`, origin);
  await student.goto(foreign.href);
  await expect(student.getByText("记录不存在", { exact: true })).toBeVisible();
  await expect(student.getByRole("complementary", { name: "日期和最近日志" })).toHaveCount(0);
  await expect(student.getByText("同组学生", { exact: true })).toHaveCount(0);
  const response = await student.request.get(new URL(`/api/journals/${peerId}/${today}`, origin).href);
  expect(response.status()).toBe(404);
});

async function expectSaveBeforeLeavingSession({
  page, advisor, date, heading, addition, exitPath, exitStatus, leave,
}: {
  page: Page;
  advisor: Page;
  date: string;
  heading: string;
  addition: string;
  exitPath: string;
  exitStatus: number;
  leave: () => Promise<void>;
}) {
  const journalUrl = journalApi(date, sessionStudentId);
  const exitUrl = new URL(exitPath, origin).href;
  const operations: string[] = [];
  page.on("request", (request) => {
    if (request.url() === journalUrl && request.method() === "PUT") operations.push("PUT");
    if (request.url() === exitUrl && request.method() === "DELETE") operations.push("DELETE");
  });
  let fail = true;
  await page.route(journalUrl, async (route) => {
    if (fail && route.request().method() === "PUT") {
      await route.fulfill({ status: 503, json: { code: "UNAVAILABLE", message: "隔离测试：退出前保存失败" } });
    } else {
      await route.continue();
    }
  });

  await pauseClock(page);
  try {
    await appendToText(page, heading, addition);
    const firstResponse = page.waitForResponse((response) => {
      const method = response.request().method();
      return (method === "PUT" && response.url() === journalUrl) || (method === "DELETE" && response.url() === exitUrl);
    }, { timeout: 8_000 });
    await leave();
    const failedSave = await firstResponse;
    expect(failedSave.request().method()).toBe("PUT");
    expect(failedSave.status()).toBe(503);
    await expect(page.getByText("实验日志保存失败。请重试或放弃未保存内容后再退出。", { exact: true })).toBeVisible();
    expect(operations).toEqual(["PUT"]);
    await expect(page).toHaveURL((url) => url.pathname === "/journals");
    await expect(editor(page).getByText(heading + addition, { exact: true })).toBeVisible();
    const active = await page.request.get(new URL("/api/session", origin).href);
    expect(active.status()).toBe(200);
    expect((await active.json()).effective.personId).toBe(sessionStudentId);
    expect(JSON.stringify((await readJournal(advisor.request.get(journalUrl))).blocks)).not.toContain(addition);

    fail = false;
    const saved = waitForWrite(page, journalUrl);
    const exited = page.waitForResponse((response) => response.url() === exitUrl && response.request().method() === "DELETE");
    await leave();
    await expectSuccessfulWrite(saved);
    expect((await exited).status()).toBe(exitStatus);
    expect(operations).toEqual(["PUT", "PUT", "DELETE"]);
    expect(JSON.stringify((await readJournal(advisor.request.get(journalUrl))).blocks)).toContain(addition);
  } finally {
    await page.clock.resume();
  }
}

test("主动退出登录先保存，当次保存失败时保留当前登录和输入", async ({ sessionStudent, advisor }) => {
  await sessionStudent.clock.install();
  const date = await enterJournals(sessionStudent);
  await expectSaveBeforeLeavingSession({
    page: sessionStudent, advisor, date, heading: "今日主要内容", addition: "，退出登录前待保存",
    exitPath: "/api/session", exitStatus: 204,
    leave: async () => {
      await sessionStudent.getByRole("button", { name: sessionStudentName, exact: true }).click();
      await sessionStudent.clock.runFor(700);
      await sessionStudent.getByRole("menuitem", { name: "退出登录", exact: true }).click();
    },
  });
  await expect(sessionStudent).toHaveURL((url) => url.pathname === "/login");
  expect((await sessionStudent.request.get(new URL("/api/session", origin).href)).status()).toBe(401);
});

test("退出代办先保存，当次保存失败时保留代办身份和输入", async ({ switcher, advisor }) => {
  await switcher.clock.install();
  await switcher.goto(new URL(`/people/${sessionStudentId}/account`, origin).href);
  await switcher.getByRole("button", { name: "切换至此身份", exact: true }).click();
  await expect(switcher.getByText(/正在代办 会话学生/)).toBeVisible();
  const date = await enterJournals(switcher);
  const exit = switcher.getByRole("button", { name: "退出切换", exact: true });
  await expectSaveBeforeLeavingSession({
    page: switcher, advisor, date, heading: "过程记录", addition: "，退出代办前待保存",
    exitPath: "/api/session/impersonation", exitStatus: 200, leave: () => exit.click(),
  });
  await expect(exit).toHaveCount(0);
  const restored = await switcher.request.get(new URL("/api/session", origin).href);
  expect(restored.status()).toBe(200);
  const { real, effective } = await restored.json();
  expect(real.personId).toBe(switcherId);
  expect(effective.personId).toBe(switcherId);
});

test("确认放弃期间，自动保存、Ctrl+S 和站内后退均不提交草稿", async ({ student }) => {
  await student.clock.install();
  const date = await enterJournals(student, "/students");
  const entry = journalApi(date);
  const initial = await readJournal(student.request.get(entry));
  const heading = "过程记录";
  const suffix = "，确认放弃的传感器读数";
  let fail = true;
  let writes = 0;
  await student.route(entry, async (route) => {
    if (route.request().method() === "PUT") {
      writes++;
      if (fail) {
        await route.fulfill({ status: 503, json: { code: "UNAVAILABLE", message: "隔离测试：临时无法保存" } });
        return;
      }
    }
    await route.continue();
  });

  await pauseClock(student);
  try {
    await appendToText(student, heading, suffix);
    const failed = waitForWrite(student, entry);
    await student.clock.runFor(3_100);
    expect((await failed).status()).toBe(503);
    await student.getByRole("button", { name: "放弃未保存内容", exact: true }).click();
    const dialog = student.getByRole("dialog", { name: "放弃未保存内容？", exact: true });
    await expect(dialog).toBeVisible();

    fail = false;
    await student.clock.runFor(3_500);
    expect(writes).toBe(1);
    await student.keyboard.press("Control+s");
    await student.clock.runFor(250);
    expect(writes).toBe(1);

    const poppedPath = await student.evaluate(() => new Promise<string>((resolve) => {
      window.addEventListener("popstate", () => resolve(window.location.pathname), { once: true });
      window.history.back();
    }));
    expect(poppedPath).toBe("/students");
    await student.clock.runFor(500);
    const afterBack = await readJournal(student.request.get(entry));
    expect({
      writes,
      revision: afterBack.revision,
      persistedDraft: JSON.stringify(afterBack.blocks).includes(suffix),
    }).toEqual({ writes: 1, revision: initial.revision, persistedDraft: false });
    await expect(student).toHaveURL((url) => url.pathname === "/journals");
    await expect(dialog).toBeVisible();

    await dialog.getByRole("button", { name: "确认放弃", exact: true }).click();
    await expect(dialog).toHaveCount(0);
    await expect(editor(student).getByText(heading, { exact: true })).toBeVisible();
    await expect(editor(student).getByText(heading + suffix, { exact: true })).toHaveCount(0);
    await student.clock.runFor(3_500);
    expect(writes).toBe(1);
  } finally {
    await student.clock.resume();
  }

  await student.reload();
  await expect(editor(student).getByText(heading, { exact: true })).toBeVisible();
  const saved = await readJournal(student.request.get(entry));
  expect(saved.revision).toBe(initial.revision);
  expect(saved.blocks).toEqual(initial.blocks);
});
