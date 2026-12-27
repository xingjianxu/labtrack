import { expect, type Page, type Response } from "@playwright/test";
import { openGroupedNav, researchData, researchUrl, test } from "./fixtures";

type TaskRef = { id: string; title: string };
type ReviewFixture = {
  path: string;
  nextPath: string;
  studentId: string;
  week: string;
  version: number;
  summary: string;
  nextSummary: string;
  conclusion: string;
  progressId: string;
  sharedTopic: { id: string; title: string };
  pendingTasks: TaskRef[];
  acceptTask: TaskRef;
  revocation: {
    studentId: string;
    version: number;
    conclusion: string;
    progressId: string;
    original: { id: string; title: string };
    target: { id: string; title: string };
  };
};

const feedbackText = "R13 浏览器私密反馈：请检查仪器编号";
const correctionReason = "R13 浏览器纠正理由：该批次尚缺一组对照";
const staleReason = "R13 浏览器旧页面不可覆盖的新理由";
const assignedTitle = "R13 浏览器交办：追加对照实验";

function reviewLink(page: Page, path: string) {
  return page.locator(`a[href="${path}"], a[href^="${path}?"]`);
}

function waitForWrite(page: Page, path: string): Promise<Response> {
  return page.waitForResponse((response) => response.request().method() === "POST"
    && new URL(response.url()).pathname === `/api${path}`);
}

async function openCorrection(page: Page, reason: string) {
  await page.getByRole("button", { name: "纠正进展", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "纠正进展", exact: true });
  await dialog.getByRole("textbox", { name: "纠正理由", exact: true }).fill(reason);
  await dialog.getByRole("combobox", { name: "进展认定", exact: true }).click();
  await page.getByRole("option", { name: "不计入进展", exact: true }).click();
  return dialog;
}

async function expectTask(page: Page, task: TaskRef, expected: object) {
  const response = await page.request.get(researchUrl(`/api/tasks/${task.id}`));
  expect(response.status()).toBe(200);
  expect(await response.json()).toMatchObject({ task: { id: task.id, ...expected } });
}

test("导师按待阅顺序处理周报，第二位导师和学生各自按当前权限查看", async ({ researchPage }) => {
  test.setTimeout(90_000);
  const data = researchData<ReviewFixture>();
  const firstAdvisor = await researchPage("advisor");
  const secondAdvisor = await researchPage("peer");
  const author = await researchPage("student");
  const topicOwner = await researchPage("other");
  const progressPath = `/progress/${data.progressId}/corrections`;

  await test.step("从侧栏进入当周待阅，分别标记同一份报告已阅", async () => {
    await firstAdvisor.goto(researchUrl("/students"));
    await openGroupedNav(firstAdvisor, "过程记录", "周报");
    await firstAdvisor.getByRole("button", { name: "待阅", exact: true }).click();
    await expect(firstAdvisor).toHaveURL((url) => url.searchParams.get("review") === "unread");
    await expect(reviewLink(firstAdvisor, data.path)).toHaveCount(1);
    await expect(reviewLink(firstAdvisor, data.nextPath)).toHaveCount(1);
    await reviewLink(firstAdvisor, data.path).click();
    await expect(firstAdvisor).toHaveURL((url) => url.pathname === data.path
      && url.searchParams.get("review") === "unread");
    await expect(firstAdvisor.getByText(data.summary, { exact: true })).toBeVisible();

    await secondAdvisor.goto(researchUrl(data.path));
    const markFirst = waitForWrite(firstAdvisor, `${data.path}/read`);
    await firstAdvisor.getByRole("button", { name: "标记已阅", exact: true }).click();
    const marked = await markFirst;
    expect(marked.status()).toBe(200);
    expect(await marked.json()).toMatchObject({ version: data.version, readAt: expect.any(String) });
    await expect(firstAdvisor.getByText("已阅", { exact: true })).toBeVisible();
    await secondAdvisor.reload();
    await expect(secondAdvisor.getByRole("button", { name: "标记已阅", exact: true })).toBeVisible();
    const markSecond = waitForWrite(secondAdvisor, `${data.path}/read`);
    await secondAdvisor.getByRole("button", { name: "标记已阅", exact: true }).click();
    expect((await markSecond).status()).toBe(200);
    await expect(secondAdvisor.getByText("已阅", { exact: true })).toBeVisible();
  });

  await test.step("反馈与纠正分别写入，拒绝旧页面的同一进展纠正", async () => {
    await firstAdvisor.getByRole("button", { name: "反馈", exact: true }).click();
    await firstAdvisor.getByRole("textbox", { name: "反馈内容", exact: true }).fill(feedbackText);
    const sending = waitForWrite(firstAdvisor, `${data.path}/feedback`);
    await firstAdvisor.getByRole("button", { name: "发送反馈", exact: true }).click();
    const feedback = await sending;
    expect(feedback.status()).toBe(201);
    expect(await feedback.json()).toMatchObject({ body: feedbackText, version: data.version });
    const current = await firstAdvisor.request.get(researchUrl(`/api${data.path}`));
    expect(await current.json()).toMatchObject({
      progress: [{ id: data.progressId, conclusion: data.conclusion, valid: true }],
    });

    const firstDialog = await openCorrection(firstAdvisor, correctionReason);
    const staleDialog = await openCorrection(secondAdvisor, staleReason);
    const correcting = waitForWrite(firstAdvisor, progressPath);
    await firstDialog.getByRole("button", { name: "保存纠正", exact: true }).click();
    const correction = await correcting;
    expect(correction.status()).toBe(200);
    expect(await correction.json()).toMatchObject({
      id: data.progressId, conclusion: data.conclusion, valid: false,
      corrections: [{ reason: correctionReason }],
    });

    const retrying = waitForWrite(secondAdvisor, progressPath);
    await staleDialog.getByRole("button", { name: "保存纠正", exact: true }).click();
    const stale = await retrying;
    expect(stale.status()).toBe(409);
    expect(await stale.json()).toMatchObject({ code: "STALE_VERSION" });
    await expect(secondAdvisor.getByText(/已更新|刷新后/).first()).toBeVisible();
  });

  const createdTask: TaskRef = await test.step("在周报中批量确认、单独验收并交办跟进任务", async () => {
    await expectTask(firstAdvisor, data.pendingTasks[0], { confirmation: "pending", status: "pending_review" });
    await expectTask(firstAdvisor, data.acceptTask, { confirmation: "confirmed", status: "pending_review" });
    await firstAdvisor.getByRole("button", { name: "批量确认", exact: true }).click();
    const confirmation = firstAdvisor.getByRole("dialog", { name: "批量确认任务", exact: true });
    for (const task of data.pendingTasks) {
      await expect(confirmation.getByText(task.title, { exact: true })).toBeVisible();
    }
    const confirming = waitForWrite(firstAdvisor, "/tasks/confirmations");
    await confirmation.getByRole("button", { name: "确认", exact: true }).click();
    expect((await confirming).status()).toBe(200);
    for (const task of data.pendingTasks) {
      await expectTask(firstAdvisor, task, { confirmation: "confirmed" });
    }
    await expectTask(firstAdvisor, data.pendingTasks[0], { status: "pending_review" });
    await expectTask(firstAdvisor, data.acceptTask, { status: "pending_review" });

    const acceptanceForTask = firstAdvisor.getByRole("listitem").filter({
      has: firstAdvisor.getByRole("link", { name: data.acceptTask.title, exact: true }),
    }).getByRole("button", { name: "验收任务", exact: true });
    await acceptanceForTask.click();
    const accepting = waitForWrite(firstAdvisor, `/tasks/${data.acceptTask.id}/status`);
    const acceptanceDialog = firstAdvisor.getByRole("dialog", { name: "验收任务", exact: true });
    await acceptanceDialog.getByRole("button", { name: "确认验收", exact: true }).click();
    expect((await accepting).status()).toBe(200);
    await expectTask(firstAdvisor, data.acceptTask, { status: "completed" });
    await expectTask(firstAdvisor, data.pendingTasks[0], { status: "pending_review" });

    await firstAdvisor.getByRole("button", { name: "交办任务", exact: true }).click();
    const assignment = firstAdvisor.getByRole("dialog", { name: "交办任务", exact: true });
    await assignment.getByRole("textbox", { name: "标题", exact: true }).fill(assignedTitle);
    await assignment.getByRole("combobox", { name: "课题", exact: true }).click();
    await firstAdvisor.getByRole("option", { name: data.sharedTopic.title, exact: true }).click();
    let lostCommand: string | undefined;
    let lostTask: string | undefined;
    await firstAdvisor.route(researchUrl(`/api/${data.path}/tasks`), async (route) => {
      lostCommand = route.request().postDataJSON().requestId;
      const committed = await route.fetch();
      expect(committed.status()).toBe(201);
      lostTask = (await committed.json()).task.id;
      await route.abort("failed");
    }, { times: 1 });
    await assignment.getByRole("button", { name: "创建任务", exact: true }).click();
    await expect(assignment.getByRole("alert")).toBeVisible();
    expect(lostCommand).toBeTruthy();
    const assigning = waitForWrite(firstAdvisor, `${data.path}/tasks`);
    await assignment.getByRole("button", { name: "创建任务", exact: true }).click();
    const assigned = await assigning;
    expect(assigned.status()).toBe(201);
    const payload = await assigned.json();
    expect(assigned.request().postDataJSON().requestId).toBe(lostCommand);
    expect(payload.task.id).toBe(lostTask);
    expect(payload).toMatchObject({
      task: {
        title: assignedTitle, topicId: data.sharedTopic.id, assignee: { id: data.studentId },
        description: "", expectedOutcome: "",
      },
    });
    await expect(firstAdvisor.getByRole("link", { name: assignedTitle, exact: true })).toBeVisible();
    return payload.task;
  });

  await test.step("学生可见反馈和纠正，课题负责人只能读共享任务", async () => {
    await author.goto(researchUrl(`/reports?weekStart=${data.week}`));
    await reviewLink(author, data.path).click();
    await expect(author.getByText(data.conclusion, { exact: true })).toBeVisible();
    await expect(author.getByText(correctionReason, { exact: true })).toBeVisible();
    await expect(author.getByText(feedbackText, { exact: true })).toBeVisible();
    await expect(author.getByRole("link", { name: assignedTitle, exact: true })).toBeVisible();
    await expect(author.getByRole("button", { name: "纠正进展", exact: true })).toHaveCount(0);
    await expect(author.getByRole("button", { name: "交办任务", exact: true })).toHaveCount(0);

    await topicOwner.goto(researchUrl(`/tasks/${createdTask.id}`));
    await expect(topicOwner.getByText(assignedTitle, { exact: true }).first()).toBeVisible();
    await expect(topicOwner.locator(`a[href^="${data.path}"]`)).toHaveCount(0);
    const oldPath = `${data.path}?version=${data.version}`;
    const refused = topicOwner.waitForResponse((response) => response.url() === researchUrl(`/api${oldPath}`));
    await topicOwner.goto(researchUrl(oldPath));
    expect((await refused).status()).toBe(404);
    await expect(topicOwner.getByText(/记录不存在|无法读取|无权/).first()).toBeVisible();
    for (const secret of [data.summary, data.conclusion, feedbackText, correctionReason]) {
      await expect(topicOwner.getByText(secret, { exact: true })).toHaveCount(0);
    }
  });

  await test.step("继续下一人，返回后保留待阅筛选及周次", async () => {
    await firstAdvisor.getByRole("link", { name: "下一人", exact: true }).click();
    await expect(firstAdvisor).toHaveURL((url) => url.pathname === data.nextPath
      && url.searchParams.get("review") === "unread");
    await expect(firstAdvisor.getByText(data.nextSummary, { exact: true })).toBeVisible();
    await firstAdvisor.getByRole("link", { name: "返回周报", exact: true }).click();
    await expect(firstAdvisor).toHaveURL((url) => url.pathname === "/reports"
      && url.searchParams.get("weekStart") === data.week && url.searchParams.get("review") === "unread");
    await expect(reviewLink(firstAdvisor, data.path)).toHaveCount(0);
    await expect(reviewLink(firstAdvisor, data.nextPath)).toHaveCount(1);
  });
});

test("退出协作课题后，周报纠正记录仍可查且不显示独立进展", async ({ researchPage }) => {
  const data = researchData<ReviewFixture>();
  const { conclusion, original, progressId, studentId, target, version } = data.revocation;
  const reason = "R13 纠正归属：结论在合作课题的范围内取得";
  const advisor = await researchPage("advisor");
  const author = await researchPage("other");
  const reportPath = data.nextPath;
  const historical = `${reportPath}?version=${version}`;
  const origin = new URL(researchUrl("/")).origin;
  const targetTopicHref = `/topics/${target.id}`;

  await advisor.goto(researchUrl(reportPath));
  const entry = advisor.getByRole("listitem").filter({ has: advisor.getByText(conclusion, { exact: true }) });
  await entry.getByRole("button", { name: "纠正进展", exact: true }).click();
  const dialog = advisor.getByRole("dialog", { name: "纠正进展", exact: true });
  await dialog.getByRole("combobox", { name: "归属课题", exact: true }).click();
  await advisor.getByRole("option", { name: target.title, exact: true }).click();
  await dialog.getByRole("textbox", { name: "纠正理由", exact: true }).fill(reason);
  const correcting = waitForWrite(advisor, `/progress/${progressId}/corrections`);
  await dialog.getByRole("button", { name: "保存纠正", exact: true }).click();
  const corrected = await correcting;
  expect(corrected.status()).toBe(200);
  expect(await corrected.json()).toMatchObject({ id: progressId, topicId: target.id, valid: true });

  const getProgress = async (page: Page, path: string) => {
    const response = await page.request.get(researchUrl(`/api${path}`));
    expect(response.status()).toBe(200);
    const report = await response.json();
    const item = report.progress.find((progress: { id: string }) => progress.id === progressId);
    expect(item).toBeDefined();
    return item;
  };

  const originalAttribution = { kind: "topic", ...original };
  const correctedAttribution = { kind: "topic", ...target };
  const hiddenAttribution = { kind: "unavailable" };
  expect(await getProgress(author, reportPath)).toMatchObject({
    conclusion, topicId: target.id, valid: true, attribution: correctedAttribution,
    corrections: [{
      reason, previousTopicId: original.id, topicId: target.id, attributionChanged: true,
      previousAttribution: originalAttribution, attribution: correctedAttribution,
    }],
  });
  expect(await getProgress(author, historical)).toMatchObject({
    conclusion, topicId: original.id, valid: true, attribution: originalAttribution,
  });
  const viewedProgress = author.getByRole("listitem").filter({
    has: author.getByText(conclusion, { exact: true }),
  });
  const attributionRow = viewedProgress.locator(":scope > div").first();
  const corrections = viewedProgress.getByRole("list", { name: "纠正记录" });
  for (const { path, title } of [
    { path: reportPath, title: target.title },
    { path: historical, title: original.title },
  ]) {
    await author.goto(researchUrl(path));
    await expect(attributionRow.getByRole("link", { name: title, exact: true })).toBeVisible();
    await expect(corrections.getByRole("link", { name: target.title, exact: true })).toBeVisible();
    await expect(corrections.getByText(reason, { exact: true })).toBeVisible();
  }

  const members = `/api/topics/${target.id}/members`;
  const removal = { action: "remove", studentId };
  const preview = await advisor.request.post(researchUrl(`${members}/preview`), {
    headers: { Origin: origin }, data: removal,
  });
  expect(preview.status()).toBe(200);
  const { scopeVersion } = await preview.json();
  const removed = await advisor.request.post(researchUrl(members), {
    headers: { Origin: origin }, data: { ...removal, scopeVersion, handoffs: [] },
  });
  expect(removed.status()).toBe(200);
  const blocked = await author.request.get(researchUrl(`/api${targetTopicHref}`));
  expect(blocked.status()).toBe(404);

  for (const { path, topicId, attribution } of [
    { path: reportPath, topicId: null, attribution: hiddenAttribution },
    { path: historical, topicId: original.id, attribution: originalAttribution },
  ]) {
    const progress = await getProgress(author, path);
    expect(progress).toMatchObject({
      conclusion, topicId, valid: true, attribution,
      corrections: [{
        reason, previousTopicId: original.id, topicId: null, attributionChanged: true,
        previousAttribution: originalAttribution, attribution: hiddenAttribution,
      }],
    });
    expect(JSON.stringify(progress)).not.toContain(target.id);
    expect(JSON.stringify(progress)).not.toContain(target.title);
    await author.goto(researchUrl(path));
    await expect(author.getByText(conclusion, { exact: true })).toBeVisible();
    await expect(author.getByText(reason, { exact: true })).toBeVisible();
    await expect(corrections.getByText("归属课题不可查看", { exact: true })).toBeVisible();
    if (topicId) {
      await expect(attributionRow.getByRole("link", { name: original.title, exact: true })).toBeVisible();
    } else {
      await expect(attributionRow.getByText("归属课题不可查看", { exact: true })).toBeVisible();
    }
    await expect(viewedProgress.getByText(/^(归为)?独立进展$/)).toHaveCount(0);
    await expect(author.locator(`a[href="${targetTopicHref}"]`)).toHaveCount(0);
    await expect(author.getByText(target.title, { exact: true })).toHaveCount(0);
  }

  expect(await getProgress(advisor, reportPath)).toMatchObject({
    topicId: target.id, valid: true, attribution: correctedAttribution,
  });
  expect(await getProgress(advisor, historical)).toMatchObject({
    topicId: original.id, valid: true, attribution: originalAttribution,
    corrections: [{ reason, attribution: correctedAttribution }],
  });
  const progress = await advisor.request.get(researchUrl(
    `/api/people/${studentId}/progress?from=${data.week}&to=${data.week}&topicId=${target.id}`,
  ));
  expect(progress.status()).toBe(200);
  expect(await progress.json()).toEqual([expect.objectContaining({ id: progressId, topicId: target.id, valid: true })]);
});
