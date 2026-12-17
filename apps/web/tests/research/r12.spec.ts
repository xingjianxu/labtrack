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
  topic: { id: string; title: string };
  readerName: string;
  pending: { id: string; requestedDueDate: string; note: string };
  review: string;
  file: { url: string; filename: string };
  logText: string;
};

const taskUrl = (task: Pick<Task, "id">) => `/tasks/${task.id}`;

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

test("未决改期在暂停和恢复后仍可见，过期的恢复操作被拒绝", async ({ researchPage }) => {
  const { waiting, pending, review } = researchData<Fixture>();
  const advisor = await researchPage("advisor");
  const peer = await researchPage("peer");
  const student = await researchPage("student");
  const path = taskUrl(waiting);
  await advisor.goto(researchUrl(path));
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
  await expect(advisor.getByText(pending.note, { exact: true })).toBeVisible();

  await student.goto(researchUrl(path));
  await expect(student.getByText("已暂缓", { exact: true }).first()).toBeVisible();
  await expect(student.getByRole("button", { name: "处置任务", exact: true })).toHaveCount(0);
  await expect(student.getByRole("button", { name: "新增日志", exact: true })).toHaveCount(0);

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
  await expect(peer.getByText(/已更新|重新查看|重新加载/).first()).toBeVisible();
  await expect(advisor.getByText(pending.note, { exact: true })).toBeVisible();
  const current = await student.request.get(researchUrl(`/api${path}`));
  expect(await current.json()).toMatchObject({
    task: { dueDate: waiting.dueDate, status: "in_progress", disposition: { state: "active" } },
    pendingDeadlineRequest: pending,
  });
  await student.reload();
  await expect(student.getByRole("button", { name: "新增日志", exact: true })).toBeVisible();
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
