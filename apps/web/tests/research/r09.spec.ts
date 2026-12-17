import { expect, type Page } from "@playwright/test";
import { researchData, researchUrl, test } from "./fixtures";

test.use({ actionTimeout: 10_000 });

type GuidanceFixture = {
  studentId: string;
  studentName: string;
  advisorName: string;
  day: string;
  reviewDay: string;
  task: { id: string; title: string };
  body: string;
  excerpt: string;
  journalComment: string;
  sharedMembership: boolean;
  conflictId: string;
  conflictDay: string;
  advisorRecordId: string;
  advisorRecordQuestion: string;
};

type Guidance = {
  id: string;
  studentId: string;
  taskId: string;
  journalDate: string;
  state: "open" | "following" | "resolved";
  reviewOn: string | null;
};

const question = "R09 浏览器私密问题：末次重复实验读数不稳定";
const attempts = "R09 浏览器私密方法：核对留样编号与校准时间";
const need = "R09 浏览器私密请求：请帮助判断仪器漂移";
const reply = "R09 浏览器私密回复：用同批空白样重新校准";
const followUp = "R09 浏览器私密决定：下周核对空白样结果";
const resolution = "R09 浏览器私密结果：校准有效，已完成复测";

function apiResponse(page: Page, path: string, method: string) {
  return page.waitForResponse((response) => response.url() === researchUrl(path)
    && response.request().method() === method);
}

function action(page: Page, name: string) {
  return page.getByText(name, { exact: true });
}

async function enterReview(page: Page, day: string, decision: string, previousDecision?: string) {
  await page.getByRole("button", { name: "安排复查", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "安排复查", exact: true });
  const decisionInput = dialog.getByRole("textbox", { name: "处理决定", exact: true });
  if (previousDecision) await expect(decisionInput).toHaveValue(previousDecision);
  const date = dialog.getByRole("combobox", { name: "复查日期", exact: true });
  await date.fill(day);
  await date.press("Enter");
  await decisionInput.fill(decision);
  return dialog;
}

async function selectExcerpt(page: Page, body: string, excerpt: string) {
  const paragraph = page.getByRole("textbox", { name: "实验日志正文", exact: true })
    .getByText(body, { exact: true });
  await expect(paragraph).toBeVisible();
  await paragraph.evaluate((container, text) => {
    const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const start = node.textContent?.indexOf(text) ?? -1;
      if (start < 0) continue;
      const selection = window.getSelection();
      if (!selection) throw new Error("Selection API is unavailable");
      selection.setBaseAndExtent(node, start, node, start + text.length);
      return;
    }
    throw new Error("The excerpt does not appear in the rendered journal");
  }, excerpt);
}

test("日志和任务打开同一私密指导，复查、解决和明确分享从浏览器完成", async ({ researchPage }) => {
  test.setTimeout(90_000);
  const data = researchData<GuidanceFixture>();
  const student = await researchPage("student");
  const advisor = await researchPage("advisor");
  const outsider = await researchPage("outsider");
  const journal = researchUrl(`/journals?studentId=${data.studentId}&date=${data.day}`);
  const journalApi = `/api/journals/${data.studentId}/${data.day}`;
  const task = researchUrl(`/tasks/${data.task.id}`);
  const discussionApi = `/api/tasks/${data.task.id}/discussion`;
  let guidanceId = "";

  await test.step("从锁定日志发起求助，在任务入口找回同一个私密线程", async () => {
    await student.goto(journal);
    await expect(student.getByText("已锁定", { exact: true })).toBeVisible();
    await action(student, "请求导师帮助").click();
    await expect(student).toHaveURL((url) => url.pathname === "/guidance");
    const composer = student.getByRole("dialog", { name: "请求导师帮助", exact: true });
    await composer.getByRole("textbox", { name: "问题" }).fill(question);
    await composer.getByRole("textbox", { name: "已尝试的方法", exact: true }).fill(attempts);
    await composer.getByRole("textbox", { name: "期望的帮助", exact: true }).fill(need);
    const created = apiResponse(student, "/api/guidance", "POST");
    await composer.getByRole("button", { name: "发送求助", exact: true }).click();
    const response = await created;
    expect(response.status()).toBe(201);
    const thread = await response.json() as Guidance;
    expect(thread).toMatchObject({ studentId: data.studentId, journalDate: data.day, taskId: data.task.id, state: "open" });
    guidanceId = thread.id;

    await student.goto(task);
    await action(student, "请求导师帮助").click();
    await expect(student).toHaveURL((url) => url.pathname === "/guidance");
    const existing = student.getByRole("link", { name: question, exact: true });
    await expect(existing).toHaveAttribute("href", `/guidance?id=${guidanceId}`);
    await expect(composer).toHaveCount(0);
    await existing.click();
    await expect(student).toHaveURL((url) => url.pathname === "/guidance" && url.searchParams.get("id") === guidanceId);
    const readBack = await student.request.get(researchUrl(`/api/guidance?taskId=${data.task.id}`));
    expect(readBack.status()).toBe(200);
    expect(await readBack.json()).toEqual([expect.objectContaining({ id: guidanceId, question, attempts, need })]);
  });

  await test.step("导师从指导入口回复并安排复查，当事学生解决并保留复查日期", async () => {
    await advisor.goto(researchUrl("/"));
    await advisor.getByRole("navigation", { name: "主导航" }).getByText("指导", { exact: true }).click();
    await expect(advisor).toHaveURL((url) => url.pathname === "/guidance");
    await advisor.getByRole("link", { name: question, exact: true }).click();
    await expect(advisor).toHaveURL((url) => url.pathname === "/guidance" && url.searchParams.get("id") === guidanceId);
    await expect(advisor.getByText(question, { exact: true })).toBeVisible();
    await expect(advisor.getByText(attempts, { exact: true })).toBeVisible();
    await expect(advisor.getByText(need, { exact: true })).toBeVisible();
    await advisor.getByRole("textbox", { name: "回复", exact: true }).fill(reply);
    const replied = apiResponse(advisor, `/api/guidance/${guidanceId}/replies`, "POST");
    await advisor.getByRole("button", { name: "发送回复", exact: true }).click();
    expect((await replied).status()).toBe(201);
    await expect(advisor.getByText(reply, { exact: true })).toBeVisible();

    const review = await enterReview(advisor, data.reviewDay, followUp);
    const followed = apiResponse(advisor, `/api/guidance/${guidanceId}`, "PATCH");
    await review.getByRole("button", { name: "保存复查安排", exact: true }).click();
    const followResponse = await followed;
    expect(followResponse.status()).toBe(200);
    expect(await followResponse.json()).toMatchObject({ state: "following", reviewOn: data.reviewDay, decision: followUp });

    await student.goto(researchUrl(`/guidance?id=${guidanceId}`));
    await expect(student.getByText(reply, { exact: true })).toBeVisible();
    await expect(student.getByText(followUp, { exact: true })).toBeVisible();
    await student.getByRole("button", { name: "标记已解决", exact: true }).click();
    const finish = student.getByRole("dialog", { name: "标记已解决", exact: true });
    const outcome = finish.getByRole("textbox", { name: "处理结果" });
    await expect(outcome).toHaveValue("");
    await outcome.fill(resolution);
    const resolved = apiResponse(student, `/api/guidance/${guidanceId}`, "PATCH");
    await finish.getByRole("button", { name: "确认解决", exact: true }).click();
    const resolveResponse = await resolved;
    expect(resolveResponse.status()).toBe(200);
    expect(await resolveResponse.json()).toMatchObject({
      state: "resolved", reviewOn: data.reviewDay, decision: followUp, result: resolution,
    });
    await expect(student.getByText("已解决", { exact: true })).toBeVisible();
    await expect(student.getByText(followUp, { exact: true })).toBeVisible();
    await expect(student.getByText(resolution, { exact: true })).toBeVisible();
    await expect(student.getByText(data.reviewDay, { exact: true })).toBeVisible();
    await student.getByRole("button", { name: "处理记录", exact: true }).click();
    const priorReview = student.getByRole("article").filter({ hasText: followUp });
    await expect(priorReview).toContainText(data.advisorName);
    await expect(priorReview).toContainText(data.reviewDay);
    const resultHistory = student.getByRole("article").filter({ hasText: resolution });
    await expect(resultHistory).toContainText(data.studentName);
    await expect(resultHistory).toContainText(data.reviewDay);
  });

  await test.step("在日志内选取文字，预览不会发言，确认只发布选区中的字句", async () => {
    await student.goto(journal);
    await selectExcerpt(student, data.body, data.excerpt);
    await action(student, "分享摘录").click();
    const publisher = student.getByRole("dialog", { name: "分享摘录", exact: true });
    await publisher.getByRole("combobox", { name: "发布到任务", exact: true }).click();
    await student.getByRole("option", { name: data.task.title, exact: true }).click();
    await expect(publisher.getByRole("textbox", { name: "摘录文字", exact: true })).toHaveValue(data.excerpt);
    const pending = apiResponse(student, discussionApi, "POST");
    await publisher.getByRole("button", { name: "预览摘录", exact: true }).click();
    const preview = await pending;
    expect(preview.status()).toBe(200);
    expect(await preview.json()).toMatchObject({ body: data.excerpt });
    const previewDialog = student.getByRole("dialog", { name: "预览任务讨论摘录", exact: true });
    await expect(previewDialog.getByLabel("将发布的摘录", { exact: true })).toHaveText(data.excerpt);
    const discussion = await student.request.get(researchUrl(discussionApi));
    expect(discussion.status()).toBe(200);
    expect(await discussion.json()).toEqual({ canPost: true, items: [] });
    const posted = apiResponse(student, discussionApi, "POST");
    await previewDialog.getByRole("button", { name: "确认发布", exact: true }).click();
    const response = await posted;
    expect(response.status()).toBe(201);
    expect(await response.json()).toEqual({
      id: expect.any(String), author: { id: data.studentId, name: data.studentName, kind: "student" },
      body: data.excerpt, createdAt: expect.any(String),
    });
    await student.goto(task);
    await expect(student.getByText(data.excerpt, { exact: true })).toBeVisible();
    for (const privateText of [question, attempts, need, reply, followUp, resolution, data.body, data.journalComment]) {
      await expect(student.getByText(privateText, { exact: true })).toHaveCount(0);
    }
  });

  await test.step("在浏览器重访无权的私密来源，协作成员只能读公开讨论", async () => {
    const discussion = await outsider.request.get(researchUrl(discussionApi));
    expect(discussion.status()).toBe(404);
    const other = data.sharedMembership ? await researchPage("other") : outsider;
    if (data.sharedMembership) {
      await other.goto(task);
      await expect(other.getByText(data.excerpt, { exact: true })).toBeVisible();
      await expect(other.getByRole("textbox", { name: "讨论内容", exact: true })).toHaveCount(0);
      await expect(action(other, "请求导师帮助")).toHaveCount(0);
      const reverse = await other.request.get(researchUrl(`/api/tasks/${data.task.id}/journal-links`));
      expect(reverse.status()).toBe(200);
      expect(await reverse.json()).toEqual([]);
      expect(await other.locator(`a[href*="/journals"][href*="${data.studentId}"]`).count()).toBe(0);
    }

    const oldGuidance = `/guidance?id=${guidanceId}`;
    const deniedGuidance = apiResponse(other, `/api${oldGuidance}`, "GET");
    await other.goto(researchUrl(oldGuidance));
    expect((await deniedGuidance).status()).toBe(404);
    await expect(other.getByText("记录不存在", { exact: true })).toBeVisible();
    await expect(other.getByText(question, { exact: true })).toHaveCount(0);
    await expect(other.getByText(reply, { exact: true })).toHaveCount(0);

    const deniedJournal = apiResponse(other, journalApi, "GET");
    await other.goto(journal);
    expect((await deniedJournal).status()).toBe(404);
    await expect(other.getByText("记录不存在", { exact: true })).toBeVisible();
    await expect(other.getByText(data.body, { exact: true })).toHaveCount(0);
    await expect(other.getByText(data.journalComment, { exact: true })).toHaveCount(0);

    const admin = await researchPage("admin");
    await admin.goto(researchUrl(oldGuidance));
    await expect(admin.getByText("仅在组学生和导师可使用指导", { exact: true })).toBeVisible();
    await expect(admin.getByRole("navigation", { name: "主导航" }).getByText("指导", { exact: true })).toHaveCount(0);
    await expect(admin.getByText(question, { exact: true })).toHaveCount(0);
  });
});

test("同一指导的陈旧复查表单被拒绝，须先回看当前安排再重新编辑", async ({ researchPage }) => {
  const data = researchData<GuidanceFixture>();
  const advisor = await researchPage("advisor");
  const peer = await researchPage("peer");
  const path = `/guidance?id=${data.conflictId}`;
  const endpoint = `/api/guidance/${data.conflictId}`;
  const firstDecision = "R09 当前已保存的复查决定";
  const staleDecision = "R09 第二位导师打开旧表单时的草稿";
  const updatedDecision = "R09 看过最新安排后明确提交的新决定";
  await advisor.goto(researchUrl(path));
  await peer.goto(researchUrl(path));
  const current = await enterReview(advisor, data.reviewDay, firstDecision);
  const stale = await enterReview(peer, data.conflictDay, staleDecision);

  const saved = apiResponse(advisor, endpoint, "PATCH");
  await current.getByRole("button", { name: "保存复查安排", exact: true }).click();
  expect((await saved).status()).toBe(200);
  const rejected = apiResponse(peer, endpoint, "PATCH");
  await stale.getByRole("button", { name: "保存复查安排", exact: true }).click();
  const rejectedResponse = await rejected;
  expect(rejectedResponse.status()).toBe(409);
  expect(await rejectedResponse.json()).toMatchObject({ code: "STALE_VERSION" });
  await expect(stale).toHaveCount(0);
  await expect(peer.getByText(firstDecision, { exact: true })).toBeVisible();
  await expect(peer.getByText(data.reviewDay, { exact: true })).toBeVisible();

  const reopen = await enterReview(peer, data.conflictDay, updatedDecision, firstDecision);
  const updated = apiResponse(peer, endpoint, "PATCH");
  await reopen.getByRole("button", { name: "保存复查安排", exact: true }).click();
  const updateResponse = await updated;
  expect(updateResponse.status()).toBe(200);
  expect(await updateResponse.json()).toMatchObject({ state: "following", decision: updatedDecision, reviewOn: data.conflictDay });
  await expect(peer.getByText(updatedDecision, { exact: true })).toBeVisible();
});

test("导师单独指导的记录对当事学生显示为私密且无摘录动作", async ({ researchPage }) => {
  const data = researchData<GuidanceFixture>();
  const student = await researchPage("student");
  await student.goto(researchUrl(`/guidance?id=${data.advisorRecordId}`));
  await expect(student.getByText(data.advisorRecordQuestion, { exact: true })).toBeVisible();
  await expect(student.getByRole("button", { name: "分享摘录", exact: true })).toHaveCount(0);
});

test("从学生深链接记录单独指导时，提交前显示当前接收人", async ({ researchPage }) => {
  const data = researchData<GuidanceFixture>();
  const advisor = await researchPage("advisor");
  await advisor.goto(researchUrl(`/guidance?studentId=${data.studentId}`));
  await advisor.getByRole("button", { name: "记录单独指导", exact: true }).click();
  const compose = advisor.getByRole("dialog", { name: "记录单独指导", exact: true });
  await expect(compose.getByRole("link", { name: data.studentName, exact: true }))
    .toHaveAttribute("href", `/people/${data.studentId}`);
  await compose.getByRole("textbox", { name: "问题" }).fill("R09 深链接记录到已显示接收人的单独指导");
  const saved = apiResponse(advisor, "/api/guidance", "POST");
  await compose.getByRole("button", { name: "保存指导记录", exact: true }).click();
  const response = await saved;
  expect(response.status()).toBe(201);
  expect(await response.json()).toMatchObject({ studentId: data.studentId, studentName: data.studentName });
});
