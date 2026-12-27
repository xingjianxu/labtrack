import { expect, test, type Page } from "@playwright/test";

test.use({ launchOptions: { executablePath: process.env.LABTRACK_CHROMIUM } });

const origin = new URL(process.env.LABTRACK_PUBLIC_URL!).origin;

test("组会单栏列表支持分页、汇报学生、举行日期范围和主题组合筛选", async ({ context, page }) => {
  await context.addCookies([{ name: "labtrack_session", value: process.env.LABTRACK_STUDENT_SESSION!, url: origin }]);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.clock.setFixedTime(new Date("2026-12-06T12:00:00Z"));
  await page.goto(new URL("/meetings", origin).href);

  const list = page.getByRole("region", { name: "组会列表", exact: true });
  const toolbar = list.getByRole("group", { name: "组会列表操作" });
  const rows = list.getByRole("link", { name: /^Calendar meeting / });
  const pagination = list.getByRole("navigation", { name: "分页" });
  const search = toolbar.getByRole("textbox", { name: "搜索组会主题" });
  const student = toolbar.getByRole("combobox", { name: "汇报学生" });
  const start = toolbar.getByRole("combobox", { name: "举行日期范围 · 开始日期" });
  const end = toolbar.getByRole("combobox", { name: "举行日期范围 · 结束日期" });

  await expect(rows).toHaveCount(10);
  await expect(page.getByRole("region", { name: "组会日历" })).toHaveCount(0);
  await expect(toolbar.getByRole("button", { name: "安排组会" })).toHaveCount(0);
  await expect(list.getByRole("listitem").first()).toContainText("参会 3 人");
  await expect(list.getByRole("listitem").first()).toContainText("汇报 1 份");
  await pagination.getByRole("button", { name: "下一页" }).click();
  await expect(rows).toHaveCount(2);
  await search.fill(" CALENDAR meeting ");
  await expect(rows).toHaveCount(10);

  await student.fill("测试学生");
  await page.getByRole("option", { name: "测试学生", exact: true }).click();
  await expect(rows).toHaveText(["Calendar meeting 12", "Calendar meeting 04", "Calendar meeting 02"]);
  await start.fill("2026-12-08");
  await start.press("Enter");
  await end.fill("2026-12-12");
  await end.press("Enter");
  await expect(rows).toHaveText(["Calendar meeting 04", "Calendar meeting 02"]);

  await search.fill(" MEETING 02 ");
  await expect(rows).toHaveText(["Calendar meeting 02"]);
  await search.fill("meeting 03");
  await expect(list.getByText("没有符合条件的组会")).toBeVisible();
  await student.hover();
  await toolbar.getByRole("button", { name: "清除选择" }).click();
  await expect(rows).toHaveText(["Calendar meeting 03"]);
  await search.clear();
  await expect(rows).toHaveText(["Calendar meeting 04", "Calendar meeting 03", "Calendar meeting 02"]);

  await student.fill("毕业学生");
  await page.getByRole("option", { name: "毕业学生", exact: true }).click();
  await expect(rows).toHaveText(["Calendar meeting 03"]);
  await toolbar.getByRole("button", { name: "清除日期" }).click();
  await expect(rows).toHaveText(["Calendar meeting 01", "Calendar meeting 03"]);
  await rows.last().click();
  await expect(page).toHaveURL(/\/meetings\/[\w-]+$/);
  await expect(page.getByRole("heading", { name: "Calendar meeting 03" })).toBeVisible();
  await page.goBack();
  await expect(rows).toHaveText(["Calendar meeting 01", "Calendar meeting 03"]);
  await expect(rows.last()).toBeFocused();
});

test("窄屏组会工具栏可以筛选和安排组会", async ({ context, page }) => {
  await context.addCookies([{ name: "labtrack_session", value: process.env.LABTRACK_BROWSER_SESSION!, url: origin }]);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.clock.setFixedTime(new Date("2026-12-29T18:00:00Z"));
  await page.goto(new URL("/meetings", origin).href);

  const list = page.getByRole("region", { name: "组会列表", exact: true });
  const toolbar = list.getByRole("group", { name: "组会列表操作" });
  const schedule = toolbar.getByRole("button", { name: "安排组会" });
  await expect(schedule).toBeVisible();
  await expect(toolbar.getByRole("combobox", { name: "汇报学生" })).toBeEnabled();
  await expect(toolbar.getByRole("combobox", { name: "举行日期范围 · 结束日期" })).toBeVisible();
  await expect(list.getByRole("link", { name: /^Calendar meeting / })).toHaveCount(10);
  const listBox = (await list.boundingBox())!;
  expect(listBox.x + listBox.width).toBeLessThanOrEqual(390);
  expect(await list.evaluate((element) => element.scrollWidth)).toBeLessThanOrEqual(Math.ceil(listBox.width));

  await schedule.click();
  const dialog = page.getByRole("dialog", { name: "安排组会" });
  await expect(dialog).toBeVisible();
  const timeLabel = "开始时刻（北京时间）";
  await dialog.getByLabel(timeLabel).fill("00:35");
  await dialog.getByRole("textbox", { name: "主题" }).fill("工具栏安排组会");
  await dialog.getByRole("button", { name: "创建组会" }).click();
  await expect(page).toHaveURL(/\/meetings\/[\w-]+$/);
  await expect(page.getByRole("heading", { name: "工具栏安排组会" })).toBeVisible();
  await expect(page.locator('time[datetime="2026-12-29T16:35:00Z"]')).toHaveText("2026-12-30 00:35");

  await page.getByRole("button", { name: "编辑信息" }).click();
  const edit = page.getByRole("dialog", { name: "编辑组会信息" });
  await expect(edit.getByLabel(timeLabel)).toHaveValue("00:35");
  await edit.getByLabel(timeLabel).fill("15:20");
  await edit.getByRole("button", { name: "保存" }).click();
  await expect(page.locator('time[datetime="2026-12-30T07:20:00Z"]')).toHaveText("2026-12-30 15:20");

  await page.goto(new URL("/meetings", origin).href);
  const meeting = list.getByRole("listitem").filter({ hasText: "工具栏安排组会" });
  await expect(meeting.locator("time")).toHaveText("2026-12-30 15:20");
  await meeting.getByRole("link", { name: "工具栏安排组会" }).click();
  await page.getByRole("button", { name: "编辑信息" }).click();
  await edit.getByLabel(timeLabel).fill("");
  await edit.getByRole("button", { name: "保存" }).click();
  await expect(page.locator('time[datetime="2026-12-30"]')).toHaveText("2026-12-30");
});

test("组会列表区分无排期和请求失败", async ({ context, page }) => {
  await context.addCookies([{ name: "labtrack_session", value: process.env.LABTRACK_STUDENT_SESSION!, url: origin }]);
  await page.route("**/api/meetings", (route) => route.fulfill({ json: [] }), { times: 1 });
  await page.goto(new URL("/meetings", origin).href);
  await expect(page.getByText("暂无组会排期")).toBeVisible();

  await page.route("**/api/meetings", (route) => route.abort("failed"));
  await page.reload();
  await expect(page.getByRole("alert")).toContainText("无法读取组会列表");
  await expect(page.getByText("暂无组会排期")).toHaveCount(0);
});

test("学生选项读取失败后仍可查询组会主题", async ({ context, page }) => {
  await context.addCookies([{ name: "labtrack_session", value: process.env.LABTRACK_STUDENT_SESSION!, url: origin }]);
  await page.route("**/api/people?kind=student&publicOnly=true", (route) => route.abort("failed"));
  await page.goto(new URL("/meetings", origin).href);

  await expect(page.getByRole("alert")).toContainText("无法读取汇报学生");
  await expect(page.getByRole("combobox", { name: "汇报学生" })).toBeDisabled();
  await expect(page.getByRole("combobox", { name: "举行日期范围 · 开始日期" })).toBeEnabled();
  await page.getByRole("textbox", { name: "搜索组会主题" }).fill("Calendar meeting 02");
  await expect(page.getByRole("link", { name: "Calendar meeting 02" })).toBeVisible();
});

const originHeaders = { Origin: origin };
const meetingEditor = (page: Page, label: string) => page.locator(`[aria-label="${label}"][contenteditable="true"]`);

async function createDraftMeeting(page: Page, title: string) {
  const created = await page.request.post(origin + "/api/meetings", {
    headers: originHeaders,
    data: { heldDate: "2026-12-21", title, attendeeIds: [process.env.LABTRACK_STUDENT_PERSON_ID] },
  });
  expect(created.status()).toBe(201);
  return created.json();
}

test("修改组会时刻遇到并发编辑，核对后只提交改动字段", async ({ context, page }) => {
  await context.addCookies([{ name: "labtrack_session", value: process.env.LABTRACK_BROWSER_SESSION!, url: origin }]);
  const meeting = await createDraftMeeting(page, "排程校对");
  const path = `${origin}/api/meetings/${meeting.id}`;
  await page.goto(`${origin}/meetings/${meeting.id}`);
  await page.getByRole("button", { name: "编辑信息" }).click();
  const dialog = page.getByRole("dialog", { name: "编辑组会信息" });
  await dialog.getByLabel("开始时刻（北京时间）").fill("13:15");
  const other = await page.request.patch(path, {
    headers: originHeaders, data: { version: meeting.version, title: "其他会话已改主题" },
  });
  expect(other.ok()).toBeTruthy();
  const save = dialog.getByRole("button", { name: "保存", exact: true });
  await save.click();
  await expect(dialog).toContainText("其他会话已改主题");
  await expect(save).toBeDisabled();
  await dialog.getByRole("button", { name: "核对后保留我的修改" }).click();
  await expect(dialog.getByRole("textbox", { name: "主题" })).toHaveValue("其他会话已改主题");
  const saved = page.waitForResponse((res) => res.url() === path && res.request().method() === "PATCH");
  await save.click();
  expect((await saved).request().postDataJSON()).toEqual({ version: (await other.json()).version, heldTime: "13:15" });
  await expect(page.getByRole("heading", { name: "其他会话已改主题" })).toBeVisible();
  await expect(page.locator('time[datetime="2026-12-21T05:15:00Z"]')).toBeVisible();
});

test("纪要冲突保留草稿，组会信息和议程回包不会前移纪要基线", async ({ browser, context, page }) => {
  await context.addCookies([{ name: "labtrack_session", value: process.env.LABTRACK_BROWSER_SESSION!, url: origin }]);
  const advisor = await browser.newContext();
  await advisor.addCookies([{ name: "labtrack_session", value: process.env.LABTRACK_ADVISOR_SESSION!, url: origin }]);
  const peer = await advisor.newPage();
  try {
    const meeting = await createDraftMeeting(page, "核对纪要测试");
    const apiPath = `/api/meetings/${meeting.id}`;
    const url = origin + "/meetings/" + meeting.id;
    await Promise.all([page.goto(url), peer.goto(url)]);
    const editor = meetingEditor(page, "会议纪要");
    const peerEditor = meetingEditor(peer, "会议纪要");
    const save = (view: Page) => view.getByRole("button", { name: "保存纪要", exact: true });
    const nextVersion = page.locator('[aria-label="最新会议纪要"]');
    const keep = page.getByRole("button", { name: "核对完成，继续编辑", exact: true });

    await editor.fill("本页原稿");
    await peerEditor.fill("导师保存的第一版");
    const peerSaved = peer.waitForResponse(origin + apiPath + "/minutes");
    await save(peer).click();
    expect((await peerSaved).status()).toBe(200);

    const losingSave = page.waitForResponse(origin + apiPath + "/minutes");
    await save(page).click();
    const rejected = await losingSave;
    expect(rejected.status()).toBe(409);
    expect(rejected.request().postDataJSON()).toMatchObject({
      minutesVersion: meeting.minutesVersion,
      blocks: [{ content: [{ text: "本页原稿" }] }],
    });
    await expect(editor).toHaveText("本页原稿");
    await expect(nextVersion).toHaveText("导师保存的第一版");
    await keep.click();

    await peerEditor.fill("另一场更新后的第二版");
    const peerNext = peer.waitForResponse(origin + apiPath + "/minutes");
    await save(peer).click();
    expect((await peerNext).status()).toBe(200);

    await page.getByRole("button", { name: "编辑信息" }).click();
    const metadata = page.getByRole("dialog", { name: "编辑组会信息" });
    await metadata.getByRole("textbox", { name: "主题" }).fill("改主题后保留纪要");
    await metadata.getByRole("button", { name: "保存", exact: true }).click();
    await expect(page.getByRole("heading", { name: "改主题后保留纪要" })).toBeVisible();
    await expect(editor).toHaveText("本页原稿");
    await expect(nextVersion).toHaveText("另一场更新后的第二版");
    await expect(save(page)).toHaveCount(0);
    await keep.click();

    await peerEditor.fill("会议议程操作期间的第三版");
    const peerLast = peer.waitForResponse(origin + apiPath + "/minutes");
    await save(peer).click();
    const remote = await (await peerLast).json();

    await page.getByRole("button", { name: "安排汇报" }).click();
    const agenda = page.getByRole("dialog", { name: "安排学生汇报" });
    await agenda.getByRole("combobox").first().click();
    await page.getByRole("option", { name: /测试学生/ }).click();
    await agenda.getByRole("button", { name: "添加至议程", exact: true }).click();
    await expect(nextVersion).toHaveText("会议议程操作期间的第三版");
    await expect(editor).toHaveText("本页原稿");

    await page.getByRole("button", { name: "放弃草稿并载入最新版" }).click();
    await expect(editor).toHaveText("会议议程操作期间的第三版");
    await expect(save(page)).toBeDisabled();
    expect(await (await page.request.get(origin + apiPath)).json()).toMatchObject({
      minutesVersion: remote.minutesVersion,
      minutesBlocks: [{ content: [{ text: "会议议程操作期间的第三版" }] }],
    });
  } finally {
    await advisor.close();
  }
});

test("纪要与汇报慢回包保留后续输入，断网可重试", async ({ context, page }) => {
  await context.addCookies([{ name: "labtrack_session", value: process.env.LABTRACK_BROWSER_SESSION!, url: origin }]);
  const meeting = await createDraftMeeting(page, "等待保存响应");
  const added = await page.request.post(origin + `/api/meetings/${meeting.id}/presentations`, {
    headers: originHeaders, data: { presenterId: process.env.LABTRACK_STUDENT_PERSON_ID, kind: "literature" },
  });
  expect(added.status()).toBe(201);
  const { presentations: [presentation] } = await added.json();

  for (const { href, resource, label, title, versionField } of [
    { href: `/meetings/${meeting.id}`, resource: `/meetings/${meeting.id}/minutes`,
      label: "会议纪要", title: "保存纪要", versionField: "minutesVersion" },
    { href: `/presentations/${presentation.id}`, resource: `/presentations/${presentation.id}/body`,
      label: "汇报正文", title: "保存正文", versionField: "version" },
  ]) {
    await page.goto(origin + href);
    const editor = meetingEditor(page, label);
    const save = page.getByRole("button", { name: title, exact: true });
    const url = origin + "/api" + resource;
    const release = Promise.withResolvers<void>();
    const committed = Promise.withResolvers<Record<string, number>>();
    await page.route(url, async (route) => {
      const response = await route.fetch();
      committed.resolve(await response.json());
      await release.promise;
      await route.fulfill({ response });
    }, { times: 1 });

    await editor.fill("第一次点击时的正文");
    await save.click();
    const initial = await committed.promise;
    await editor.fill("等待回包期间的第二次输入");
    await editor.fill("等待回包期间的第三次输入");
    release.resolve();
    await expect(save).toBeEnabled();
    await expect(editor).toHaveText("等待回包期间的第三次输入");

    await page.route(url, (route) => route.abort("internetdisconnected"), { times: 1 });
    await save.click();
    await expect(page.getByText("无法连接服务，草稿仍保留。请重试。")).toBeVisible();
    await expect(editor).toHaveText("等待回包期间的第三次输入");

    const retried = page.waitForResponse(url);
    await save.click();
    const response = await retried;
    expect(response.status()).toBe(200);
    expect(response.request().postDataJSON()).toMatchObject({
      [versionField]: initial[versionField],
      blocks: [{ content: [{ text: "等待回包期间的第三次输入" }] }],
    });
    await expect(save).toBeDisabled();
    await page.reload();
    await expect(editor).toHaveText("等待回包期间的第三次输入");
  }
});

test("纪要冲突后组会已删除时可复制或放弃本地草稿", async ({ context, page }) => {
  await context.addCookies([{ name: "labtrack_session", value: process.env.LABTRACK_BROWSER_SESSION!, url: origin }]);
  const meeting = await createDraftMeeting(page, "纪要保存期间删除");
  const href = origin + "/meetings/" + meeting.id;
  const apiPath = origin + "/api/meetings/" + meeting.id;
  const minutesUrl = apiPath + "/minutes";
  await page.goto(href);
  await meetingEditor(page, "会议纪要").fill("删除前仅此页存在的纪要");

  const competing = await page.request.put(minutesUrl, {
    headers: originHeaders, data: { minutesVersion: meeting.minutesVersion, blocks: [] },
  });
  expect(competing.status()).toBe(200);
  await page.route(minutesUrl, async (route) => {
    const stale = await route.fetch();
    expect(stale.status()).toBe(409);
    const deleted = await page.request.delete(apiPath + "?version=" + meeting.version, { headers: originHeaders });
    expect(deleted.status()).toBe(204);
    await route.fulfill({ response: stale });
  }, { times: 1 });
  await page.getByRole("button", { name: "保存纪要" }).click();
  await expect(page.locator('[aria-label="会议纪要草稿"]')).toHaveText("删除前仅此页存在的纪要");
  await expect(page.getByRole("button", { name: "复制草稿" })).toBeVisible();

  const students = page.getByRole("navigation", { name: "主导航" }).getByText("学生名册", { exact: true });
  await students.click();
  const confirm = page.getByRole("alertdialog", { name: "离开编辑？" });
  await confirm.getByRole("button", { name: "继续编辑" }).click();
  await expect(page).toHaveURL(href);
  await students.click();
  await confirm.getByRole("button", { name: "放弃修改" }).click();
  await expect(page).toHaveURL(origin + "/students");
});

test("研究方向中断、导师列表延迟时仍可选择学生，切换页面复用公开名册", async ({ page, context }) => {
  await context.addCookies([{ name: "labtrack_session", value: process.env.LABTRACK_ADVISOR_SESSION!, url: origin }]);
  let students = 0;
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (url.pathname === "/api/people" && url.searchParams.get("kind") === "student") students++;
  });
  let release: () => void = () => {};
  const wait = new Promise<void>((resolve) => { release = resolve; });
  await page.route("**/api/directions", (route) => route.abort("failed"));
  await page.route("**/api/people?kind=advisor&publicOnly=true", async (route) => {
    await wait;
    await route.continue();
  });
  try {
    await page.goto(origin + "/planning");
    await expect(page.getByRole("combobox", { name: "学生", exact: true })).toBeEnabled();
    const navigation = page.getByRole("navigation", { name: "主导航" });
    await navigation.getByRole("button", { name: "组会", exact: true }).click();
    await expect(page.getByRole("combobox", { name: "汇报学生" })).toBeEnabled();
    expect(students).toBe(1);
  } finally {
    release();
  }
});
