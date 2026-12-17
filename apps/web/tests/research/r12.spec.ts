import { expect, type Page } from "@playwright/test";
import { researchData, researchUrl, test } from "./fixtures";

type Task = { id: string; title: string; version: number; dueDate: string | null };
type Fixture = {
  source: Pick<Task, "id" | "title"> & { logId: string };
  target: Task;
  waiting: Task;
  planned: Task;
  planOwner: string;
  week: string;
  owner: { id: string; name: string };
  successor: { id: string; name: string };
  stalePlan: Task;
  mergeConflict: { source: Task; pending: Task; editable: Task };
  topic: { id: string; title: string };
  readerName: string;
  pending: { id: string; requestedDueDate: string; note: string };
  guidance: { id: string; question: string };
  review: string;
  file: { url: string; filename: string };
  logText: string;
};

const taskUrl = (task: Pick<Task, "id">) => `/tasks/${task.id}`;
const staleNotice = "任务已更新，请重新查看并选择处置";

function responseFor(page: Page, path: string, method = "GET") {
  return page.waitForResponse((response) => response.url() === researchUrl(path)
    && response.request().method() === method);
}

function dispositionResponse(page: Page, task: Pick<Task, "id">) {
  return responseFor(page, `/api${taskUrl(task)}/disposition`, "POST");
}

async function selectAction(page: Page, action: string) {
  await page.getByRole("button", { name: "处置任务", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "处置任务", exact: true });
  await dialog.getByRole("combobox", { name: "处置方式" }).click();
  await page.getByRole("option", { name: action, exact: true }).click();
  return dialog;
}

function mergeOption(task: Task, assignee: string) {
  const due = task.dueDate ? `截止 ${task.dueDate}` : "未设截止日";
  return `${task.title} · ${assignee} · ${due}`;
}

test("导师从任务列表取消处置，从详情合并并回看来源，移出课题后旧链接失权", async ({ researchPage }) => {
  const data = researchData<Fixture>();
  const advisor = await researchPage("advisor");
  const reader = await researchPage("other");
  const sourceUrl = taskUrl(data.source);
  const targetUrl = taskUrl(data.target);

  await advisor.goto(researchUrl("/tasks"));
  const list = advisor.getByRole("region", { name: "任务列表", exact: true });
  await list.getByRole("textbox", { name: "搜索任务标题", exact: true }).fill(data.source.title);
  await expect(list.getByRole("link", { name: data.source.title, exact: true })).toBeVisible();
  const cancelled = await selectAction(advisor, "合并");
  await cancelled.getByRole("button", { name: "取消", exact: true }).click();
  await expect(cancelled).toHaveCount(0);
  await list.getByRole("link", { name: data.source.title, exact: true }).click();
  await expect(advisor).toHaveURL(researchUrl(sourceUrl));
  await expect(advisor.getByText("已合并", { exact: true })).toHaveCount(0);
  await expect(advisor.getByText(data.logText, { exact: true })).toBeVisible();

  const merge = await selectAction(advisor, "合并");
  await expect(merge.getByText(data.file.filename, { exact: true })).toBeVisible();
  await merge.getByRole("combobox", { name: "合并目标", exact: true }).click();
  await advisor.getByRole("option", { name: data.target.title, exact: true }).click();
  const submitted = dispositionResponse(advisor, data.source);
  await merge.getByRole("button", { name: "确认合并", exact: true }).click();
  const merged = await submitted;
  expect(merged.status()).toBe(200);
  expect(await merged.json()).toEqual({ state: "merged", targetTaskId: data.target.id });
  await expect(merge).toHaveCount(0);
  await expect(advisor.getByText("已合并", { exact: true }).first()).toBeVisible();
  await advisor.getByRole("link", { name: data.target.title, exact: true }).first().click();
  await expect(advisor).toHaveURL(researchUrl(targetUrl));
  await expect(advisor.getByText(data.logText, { exact: true })).toHaveCount(0);
  await expect(advisor.getByText(data.file.filename, { exact: true })).toHaveCount(0);
  await advisor.getByRole("link", { name: data.source.title, exact: true }).click();
  await expect(advisor).toHaveURL(researchUrl(sourceUrl));
  await expect(advisor.getByText(data.logText, { exact: true })).toBeVisible();

  await reader.goto(researchUrl(targetUrl));
  await reader.getByRole("link", { name: data.source.title, exact: true }).click();
  await expect(reader).toHaveURL(researchUrl(sourceUrl));
  await expect(reader.getByRole("button", { name: "处置任务", exact: true })).toHaveCount(0);
  const versions = responseFor(reader, `/api${sourceUrl}/logs/${data.source.logId}/versions`);
  await reader.getByRole("button", { name: "历史版本", exact: true }).click();
  const history = await versions;
  expect(history.status()).toBe(200);
  expect(await history.json()).toMatchObject([{ version: 1 }, { version: 2 }]);
  expect((await reader.request.get(researchUrl(data.file.url))).status()).toBe(200);

  const topicUrl = `/topics/${data.topic.id}`;
  await advisor.goto(researchUrl(topicUrl));
  await advisor.getByRole("button", { name: `移出 ${data.readerName}`, exact: true }).click();
  const members = advisor.getByRole("dialog", { name: "移出成员", exact: true });
  const preview = responseFor(advisor, `/api${topicUrl}/members/preview`, "POST");
  await members.getByRole("button", { name: "预览", exact: true }).click();
  expect((await preview).status()).toBe(200);
  const removed = responseFor(advisor, `/api${topicUrl}/members`, "POST");
  await members.getByRole("button", { name: "确认移出", exact: true }).click();
  expect((await removed).status()).toBe(200);
  const forbidden = responseFor(reader, `/api${sourceUrl}`);
  await reader.reload();
  expect((await forbidden).status()).toBe(404);
  await expect(reader.getByRole("alert").filter({ hasText: "不存在" })).toBeVisible();
  await expect(reader.getByText(data.logText, { exact: true })).toHaveCount(0);
  expect((await reader.request.get(researchUrl(data.file.url))).status()).toBe(404);
  expect((await reader.request.get(researchUrl(`/api${sourceUrl}/logs/${data.source.logId}/versions`))).status()).toBe(404);
});

test("暂缓的待审改期单列在工作台，恢复后仍可裁决，过期的恢复操作被拒绝", async ({ researchPage }) => {
  const { waiting, pending, review, owner, guidance } = researchData<Fixture>();
  const advisor = await researchPage("advisor");
  const peer = await researchPage("peer");
  const student = await researchPage("student");
  const guidancePage = await student.context().newPage();
  const guideUrl = researchUrl(`/guidance?id=${guidance.id}`);
  await guidancePage.goto(guideUrl);
  const share = guidancePage.getByRole("button", { name: "分享摘录", exact: true });
  await expect(share).toBeVisible();
  const path = taskUrl(waiting);
  await advisor.goto(researchUrl(path));
  const blocked = await selectAction(advisor, "终止");
  await blocked.getByRole("textbox", { name: "终止原因", exact: true }).fill("原设备不再使用");
  await expect(blocked.getByText("请先处理来源任务的待审改期", { exact: true })).toBeVisible();
  await expect(blocked.getByRole("button", { name: "确认终止", exact: true })).toBeDisabled();
  await blocked.getByRole("button", { name: "取消", exact: true }).click();
  const paused = await selectAction(advisor, "暂缓");
  await expect(paused.getByText(pending.note, { exact: true })).toBeVisible();
  await expect(paused.getByText(pending.requestedDueDate, { exact: false })).toBeVisible();
  await paused.getByRole("combobox", { name: "复查日期", exact: true }).fill(review);
  const pause = dispositionResponse(advisor, waiting);
  await paused.getByRole("button", { name: "确认暂缓", exact: true }).click();
  const result = await pause;
  expect(result.status()).toBe(200);
  expect(await result.json()).toEqual({ state: "paused" });
  await expect(paused).toHaveCount(0);
  await expect(advisor.getByText("已暂缓", { exact: true }).first()).toBeVisible();
  await expect(advisor.getByText(review, { exact: false }).first()).toBeVisible();
  await expect(advisor.getByRole("definition").filter({ hasText: pending.note })).toBeVisible();

  await advisor.goto(researchUrl(`/research?studentId=${owner.id}`));
  const pausedChanges = advisor.getByRole("region", { name: "暂缓任务的待审改期", exact: true });
  const completedChanges = advisor.getByRole("region", { name: "已结任务的待审改期", exact: true });
  await expect(completedChanges.getByRole("link", { name: waiting.title, exact: true })).toHaveCount(0);
  await pausedChanges.getByRole("link", { name: waiting.title, exact: true }).click();
  await expect(advisor).toHaveURL(researchUrl(path));
  await expect(advisor.getByRole("button", { name: "批准改期", exact: true })).toBeVisible();

  await student.goto(researchUrl(path));
  await expect(student.getByText("已暂缓", { exact: true }).first()).toBeVisible();
  await expect(student.getByRole("button", { name: "处置任务", exact: true })).toHaveCount(0);
  await expect(student.getByRole("button", { name: "新增日志", exact: true })).toHaveCount(0);
  await expect(student.getByRole("button", { name: "发布发言", exact: true })).toHaveCount(0);
  await guidancePage.reload();
  await expect(guidancePage.getByRole("link", { name: guidance.question, exact: true })).toBeVisible();
  await expect(share).toHaveCount(0);

  await peer.goto(researchUrl(path));
  const stale = await selectAction(peer, "恢复");
  const resumed = await selectAction(advisor, "恢复");
  await expect(resumed.getByText(pending.note, { exact: true })).toBeVisible();
  const resume = dispositionResponse(advisor, waiting);
  await resumed.getByRole("button", { name: "确认恢复", exact: true }).click();
  const resumedResponse = await resume;
  expect(resumedResponse.status()).toBe(200);
  expect(await resumedResponse.json()).toEqual({ state: "active" });
  const staleResume = dispositionResponse(peer, waiting);
  await stale.getByRole("button", { name: "确认恢复", exact: true }).click();
  const conflict = await staleResume;
  expect(conflict.status()).toBe(409);
  expect(await conflict.json()).toMatchObject({ code: "STALE_VERSION" });
  await expect(stale).toHaveCount(0);
  await expect(peer.getByText(staleNotice, { exact: true })).toBeVisible();
  await expect(advisor.getByRole("definition").filter({ hasText: pending.note })).toBeVisible();
  const current = await student.request.get(researchUrl(`/api${path}`));
  expect(await current.json()).toMatchObject({
    task: { dueDate: waiting.dueDate, status: "in_progress", disposition: { state: "active" } },
    pendingDeadlineRequest: pending,
  });
  await student.reload();
  await expect(student.getByRole("button", { name: "新增日志", exact: true })).toBeVisible();
  await expect(student.getByRole("button", { name: "发布发言", exact: true })).toBeVisible();
  await guidancePage.reload();
  await expect(share).toBeVisible();
});

test("另一页重复转周计划返回同一事项，源任务仍可回看", async ({ researchPage }) => {
  const { planned, planOwner, week } = researchData<Fixture>();
  const advisor = await researchPage("advisor");
  const peer = await researchPage("peer");
  const path = taskUrl(planned);

  await advisor.goto(researchUrl(path));
  await peer.goto(researchUrl(path));
  const original = await selectAction(advisor, "转周计划");
  const retry = await selectAction(peer, "转周计划");
  for (const dialog of [original, retry]) {
    await dialog.getByRole("combobox", { name: "计划周", exact: true }).fill(week);
  }
  const submitted = dispositionResponse(advisor, planned);
  await original.getByRole("button", { name: "确认转周计划", exact: true }).click();
  const result = await submitted;
  expect(result.status()).toBe(200);
  const outcome = await result.json();
  expect(outcome).toEqual({ state: "planned", itemId: expect.any(String) });
  const repeated = dispositionResponse(peer, planned);
  await retry.getByRole("button", { name: "确认转周计划", exact: true }).click();
  const repeatedResult = await repeated;
  expect(repeatedResult.status()).toBe(200);
  expect(await repeatedResult.json()).toEqual(outcome);
  await expect(advisor.getByRole("heading", { name: planned.title, exact: true })).toBeVisible();
  await expect(advisor.getByRole("button", { name: "处置任务", exact: true })).toHaveCount(0);

  const filters = new URLSearchParams({ weekStart: week, studentId: planOwner });
  const items = await advisor.request.get(researchUrl(`/api/weekly-items?${filters}`));
  expect(items.status()).toBe(200);
  expect(await items.json()).toMatchObject([{ id: outcome.itemId, taskId: planned.id, goal: planned.title, result: null }]);
  const source = await advisor.request.get(researchUrl(`/api${path}`));
  expect(await source.json()).toMatchObject({
    task: { completedAt: null, disposition: { state: "planned", itemId: outcome.itemId } },
  });
});

test("另一位导师转派后，旧弹窗清空给原执行人的转计划备注", async ({ researchPage }) => {
  const { stalePlan, owner, successor, week } = researchData<Fixture>();
  const advisor = await researchPage("advisor");
  const peer = await researchPage("peer");
  const path = taskUrl(stalePlan);
  const note = "交给原执行人的私下复核说明";

  await advisor.goto(researchUrl(path));
  const oldPlan = await selectAction(advisor, "转周计划");
  await expect(oldPlan.getByText(owner.name, { exact: true })).toBeVisible();
  await oldPlan.getByRole("combobox", { name: "计划周", exact: true }).fill(week);
  await oldPlan.getByRole("textbox", { name: "备注", exact: true }).fill(note);

  await peer.goto(researchUrl(path));
  await peer.getByRole("button", { name: "转派任务", exact: true }).click();
  const transfer = peer.getByRole("dialog", { name: "转派任务", exact: true });
  await transfer.getByRole("combobox").click();
  await peer.getByRole("option", { name: successor.name, exact: true }).click();
  const reassigned = responseFor(peer, `/api${path}/reassign`, "POST");
  await transfer.getByRole("button", { name: "转派任务", exact: true }).click();
  expect((await reassigned).status()).toBe(200);

  const sent = dispositionResponse(advisor, stalePlan);
  await oldPlan.getByRole("button", { name: "确认转周计划", exact: true }).click();
  const rejected = await sent;
  expect(rejected.status()).toBe(409);
  expect(await rejected.json()).toMatchObject({ code: "STALE_VERSION" });
  await expect(oldPlan).toHaveCount(0);
  await expect(advisor.getByText(staleNotice, { exact: true })).toBeVisible();
  for (const person of [owner, successor]) {
    const filters = new URLSearchParams({ weekStart: week, studentId: person.id });
    const plans = await advisor.request.get(researchUrl(`/api/weekly-items?${filters}`));
    expect(plans.status()).toBe(200);
    expect((await plans.json()).some((item: { taskId?: string }) => item.taskId === stalePlan.id)).toBe(false);
  }

  await advisor.getByRole("button", { name: "处置任务", exact: true }).click();
  const newDialog = advisor.getByRole("dialog", { name: "处置任务", exact: true });
  await expect(newDialog.getByText(successor.name, { exact: true })).toBeVisible();
  await expect(newDialog.getByText(owner.name, { exact: true })).toHaveCount(0);
  await expect(newDialog.getByRole("button", { name: "确认", exact: true })).toBeDisabled();
  await newDialog.getByRole("combobox", { name: "处置方式", exact: true }).click();
  await advisor.getByRole("option", { name: "转周计划", exact: true }).click();
  await expect(newDialog.getByRole("textbox", { name: "备注", exact: true })).toHaveValue("");
  await expect(newDialog.getByRole("combobox", { name: "计划周", exact: true })).toHaveValue("");
  await newDialog.getByRole("button", { name: "确认转周计划", exact: true }).click();
  await expect(newDialog.getByRole("alert").filter({ hasText: "请选择计划周" })).toBeVisible();
});

test("同名合并目标按执行人和日期区分，待审改期可定位，已变更目标拒绝旧预览", async ({ researchPage }) => {
  const { mergeConflict: { source, pending, editable }, owner, successor } = researchData<Fixture>();
  const advisor = await researchPage("advisor");
  const peer = await researchPage("peer");
  const sourcePath = taskUrl(source);
  const updatedPath = taskUrl(editable);
  await advisor.goto(researchUrl(sourcePath));
  const dialog = await selectAction(advisor, "合并");
  const target = dialog.getByRole("combobox", { name: "合并目标", exact: true });
  await target.click();
  const pendingOption = advisor.getByRole("option", { name: mergeOption(pending, successor.name), exact: true });
  const editableOption = advisor.getByRole("option", { name: mergeOption(editable, owner.name), exact: true });
  await expect(pendingOption).toBeVisible();
  await expect(editableOption).toBeVisible();
  await pendingOption.click();
  const targetDetails = dialog.getByRole("region", { name: "目标任务详情", exact: true });
  const pendingLink = targetDetails.getByRole("link", { name: pending.title, exact: true });
  await expect(pendingLink).toHaveAttribute("href", taskUrl(pending));
  await expect(targetDetails.getByText(successor.name, { exact: true })).toBeVisible();
  await expect(dialog.getByText("请先处理目标任务的待审改期", { exact: true })).toBeVisible();
  await expect(dialog.getByRole("button", { name: "确认合并", exact: true })).toBeDisabled();
  const [pendingPage] = await Promise.all([advisor.waitForEvent("popup"), pendingLink.click()]);
  await expect(pendingPage).toHaveURL(researchUrl(taskUrl(pending)));
  await expect(pendingPage.getByRole("button", { name: "批准改期", exact: true })).toBeVisible();
  await pendingPage.close();

  await target.click();
  await editableOption.click();
  const merge = dialog.getByRole("button", { name: "确认合并", exact: true });
  await expect(merge).toBeEnabled();
  await peer.goto(researchUrl(updatedPath));
  await peer.getByRole("button", { name: "编辑任务", exact: true }).click();
  const edit = peer.getByRole("dialog", { name: "编辑任务", exact: true });
  const revisedTitle = `${editable.title}（已更新）`;
  await edit.getByRole("textbox", { name: "标题", exact: true }).fill(revisedTitle);
  const saved = responseFor(peer, `/api${updatedPath}`, "PATCH");
  await edit.getByRole("button", { name: "保存", exact: true }).click();
  expect((await saved).status()).toBe(200);
  const result = dispositionResponse(advisor, source);
  await merge.click();
  const conflict = await result;
  expect(conflict.status()).toBe(409);
  expect(await conflict.json()).toMatchObject({ code: "STALE_VERSION" });
  expect(conflict.request().postDataJSON()).toMatchObject({ targetTaskId: editable.id, targetVersion: editable.version });
  await expect(dialog).toHaveCount(0);
  await expect(advisor.getByText(staleNotice, { exact: true })).toBeVisible();

  const current = await advisor.request.get(researchUrl(`/api${sourcePath}`));
  expect(await current.json()).toMatchObject({ task: { version: source.version, disposition: { state: "active" } } });
  const retried = await selectAction(advisor, "合并");
  await expect(retried.getByRole("region", { name: "目标任务详情", exact: true })).toHaveCount(0);
  await expect(retried.getByRole("button", { name: "确认合并", exact: true })).toBeDisabled();
  await retried.getByRole("combobox", { name: "合并目标", exact: true }).click();
  await expect(advisor.getByRole("option", { name: revisedTitle, exact: true })).toBeVisible();
});
