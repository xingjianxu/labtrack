import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { expect, type Page } from "@playwright/test";
import { researchData, researchUrl, test } from "./fixtures";

type RecordLink = { id: string; title: string };
type FileLink = { url: string; filename: string; sha256: string };
type Fixture = {
  task: RecordLink;
  companion: RecordLink;
  source: RecordLink;
  target: RecordLink;
  personalTopicTitle: string;
  pausedTopicTitle: string;
  inactiveCollaboratorTopicTitle: string;
  reader: { id: string; name: string };
  logId: string;
  versions: [string, string];
  newLog: string;
  files: FileLink[];
  retiredUrl: string;
};

const requestsApi = "/api/task-topic-requests";

function apiResponse(page: Page, path: string, method = "GET") {
  return page.waitForResponse((response) => response.url() === researchUrl(path) && response.request().method() === method);
}

async function downloadFrom(page: Page, file: FileLink) {
  const link = page.getByRole("link", { name: file.filename, exact: true });
  await expect(link).toHaveAttribute("href", file.url);
  const [download] = await Promise.all([page.waitForEvent("download"), link.click()]);
  expect(download.suggestedFilename()).toBe(file.filename);
  const saved = await download.path();
  expect(createHash("sha256").update(await readFile(saved)).digest("hex")).toBe(file.sha256);
}

async function expectTaskDenied(page: Page, taskPath: string) {
  const denied = apiResponse(page, `/api${taskPath}`);
  await page.goto(researchUrl(taskPath));
  const response = await denied;
  expect(response.status()).toBe(404);
  expect(await response.json()).toMatchObject({ code: "NOT_FOUND" });
  await expect(page.getByRole("alert").filter({ hasText: "不存在" })).toBeVisible();
}

async function submitApplication(page: Page, data: Fixture, tasks: RecordLink[]) {
  await page.getByRole("button", { name: "转入协作课题", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "转入协作课题", exact: true });
  await dialog.getByRole("combobox", { name: "目标课题", exact: true }).click();
  await expect(page.getByRole("option", { name: data.target.title, exact: true })).toBeVisible();
  await expect(page.getByRole("option", { name: data.inactiveCollaboratorTopicTitle, exact: true })).toBeVisible();
  for (const name of [data.source.title, data.personalTopicTitle, data.pausedTopicTitle]) {
    await expect(page.getByRole("option", { name, exact: true })).toHaveCount(0);
  }
  await page.getByRole("option", { name: data.target.title, exact: true }).click();
  const created = apiResponse(page, requestsApi, "POST");
  await dialog.getByRole("button", { name: "提交申请", exact: true }).click();
  const response = await created;
  expect(response.status()).toBe(201);
  const submitted = response.request().postDataJSON() as { taskIds: string[]; topicId: string };
  expect(submitted.topicId).toBe(data.target.id);
  expect(submitted.taskIds.toSorted()).toEqual(tasks.map(({ id }) => id).toSorted());
  const request = await response.json() as { id: string; state: string };
  expect(request).toMatchObject({ id: expect.any(String), state: "pending" });
  return request.id;
}

test("审批前保持原课题读权，重看变化后开放历史并撤销旧链接", async ({ researchPage }) => {
  test.setTimeout(90_000);
  const data = researchData<Fixture>();
  const applicant = await researchPage("student");
  const advisor = await researchPage("advisor");
  const oldReader = await researchPage("other");
  const newReader = await researchPage("browser_reader");
  const taskPath = `/tasks/${data.task.id}`;
  const sourcePath = `/topics/${data.source.id}`;
  const targetPath = `/topics/${data.target.id}`;
  const renamedTopic = "R10 浏览器重看范围时的目标课题名称";

  await test.step("申请和申请人取消保持原课题访问", async () => {
    await oldReader.goto(researchUrl(sourcePath));
    await oldReader.getByRole("link", { name: data.task.title, exact: true }).click();
    await expect(oldReader.getByRole("heading", { name: data.task.title, exact: true })).toBeVisible();
    await downloadFrom(oldReader, data.files[0]);
    await expectTaskDenied(newReader, taskPath);

    await applicant.goto(researchUrl("/tasks"));
    await applicant.getByPlaceholder("搜索任务标题", { exact: true }).fill("R10 浏览器");
    for (const task of [data.task, data.companion]) {
      await applicant.getByRole("checkbox", { name: `选择${task.title}`, exact: true }).click();
    }
    const id = await submitApplication(applicant, data, [data.task, data.companion]);
    await applicant.goto(researchUrl(taskPath));
    const inbox = applicant.getByRole("region", { name: "任务转入申请", exact: true });
    await expect(inbox.getByRole("link", { name: data.target.title, exact: true })).toBeVisible();
    await expect(inbox.getByRole("button", { name: "预览", exact: true })).toHaveCount(0);
    await expectTaskDenied(newReader, taskPath);
    await expectTaskDenied(newReader, `/tasks/${data.companion.id}`);

    await inbox.getByRole("button", { name: "取消申请", exact: true }).click();
    const cancelDialog = applicant.getByRole("dialog", { name: "取消任务转入申请", exact: true });
    const batch = cancelDialog.getByRole("list", { name: "申请包含的任务", exact: true });
    for (const task of [data.task, data.companion]) {
      await expect(batch.getByText(task.title, { exact: true })).toBeVisible();
    }
    await expect(cancelDialog.getByRole("button", { name: "确认转入", exact: true })).toHaveCount(0);
    const cancelled = apiResponse(applicant, `${requestsApi}/${id}/decision`, "POST");
    await cancelDialog.getByRole("button", { name: "取消申请", exact: true }).click();
    const cancellation = await cancelled;
    expect(cancellation.status()).toBe(200);
    expect(await cancellation.json()).toEqual({ id, state: "cancelled" });
    await expect(inbox).toHaveCount(0);
    await expectTaskDenied(newReader, taskPath);
    await expectTaskDenied(newReader, `/tasks/${data.companion.id}`);
    expect((await oldReader.request.get(researchUrl(`/api${taskPath}`))).status()).toBe(200);
  });

  await test.step("导师先预览，新增日志后旧确认失效，重看后批准", async () => {
    await applicant.goto(researchUrl(taskPath));
    const id = await submitApplication(applicant, data, [data.task]);
    const requestPath = `${requestsApi}/${id}`;
    const unrelated = await applicant.request.post(researchUrl(requestsApi), {
      headers: { Origin: new URL(researchUrl("/")).origin },
      data: { taskIds: [data.companion.id], topicId: data.target.id },
    });
    expect(unrelated.status()).toBe(201);
    const deepLink = researchUrl(`/tasks?transferRequestId=${id}`);
    await advisor.goto(researchUrl("/people"));
    await advisor.goto(deepLink);
    const inbox = advisor.getByRole("region", { name: "任务转入申请", exact: true });
    await expect(inbox).toBeFocused();
    await expect(inbox.getByRole("link", { name: data.task.title, exact: true })).toBeVisible();
    await expect(inbox.getByRole("link", { name: data.companion.title, exact: true })).toHaveCount(0);
    await oldReader.goto(deepLink);
    await expect(oldReader.getByText("该申请已处理或当前无法查看", { exact: true })).toBeVisible();
    const previewed = apiResponse(advisor, requestPath + "/preview", "POST");
    await inbox.getByRole("button", { name: "预览", exact: true }).click();
    const firstPreview = await previewed;
    expect(firstPreview.status()).toBe(200);
    const before = await firstPreview.json();
    expect(before).toMatchObject({
      taskIds: [data.task.id], memberIds: expect.arrayContaining([data.reader.id]),
      logCount: 1, logVersionCount: 2, attachmentCount: 3,
      topicTitle: data.target.title,
    });
    const previewDialog = advisor.getByRole("dialog", { name: "任务转入预览", exact: true });
    await expect(previewDialog.getByRole("link", { name: data.reader.name, exact: true })).toBeVisible();
    await expect(previewDialog.getByRole("list", { name: "转入任务", exact: true })).toContainText(data.task.title);
    await expect(previewDialog.getByText("1 条日志 · 2 份日志版本 · 3 份附件", { exact: true })).toBeVisible();
    await expectTaskDenied(newReader, taskPath);

    await applicant.goto(researchUrl(taskPath));
    await applicant.getByRole("button", { name: "新增日志", exact: true }).click();
    const log = applicant.getByRole("dialog", { name: "新增日志", exact: true });
    await log.locator("[contenteditable=true]").fill(data.newLog);
    const savedLog = apiResponse(applicant, `/api${taskPath}/logs`, "POST");
    await log.getByRole("button", { name: "保存日志", exact: true }).click();
    expect((await savedLog).status()).toBe(201);
    await expect(applicant.getByText(data.newLog, { exact: true })).toBeVisible();

    const editor = await researchPage("advisor");
    await editor.goto(researchUrl(targetPath));
    await editor.getByRole("button", { name: "编辑课题", exact: true }).click();
    const editTopic = editor.getByRole("dialog", { name: "编辑课题", exact: true });
    await editTopic.getByRole("textbox", { name: "课题名称", exact: true }).fill(renamedTopic);
    const renamed = apiResponse(editor, `/api${targetPath}`, "PATCH");
    await editTopic.getByRole("button", { name: "保存", exact: true }).click();
    expect((await renamed).status()).toBe(200);
    await expect(editor.getByRole("heading", { name: renamedTopic, exact: true })).toBeVisible();

    const stale = apiResponse(advisor, requestPath + "/decision", "POST");
    await previewDialog.getByRole("button", { name: "确认转入", exact: true }).click();
    const conflict = await stale;
    expect(conflict.status()).toBe(409);
    expect(await conflict.json()).toMatchObject({ code: "STALE_VERSION" });
    expect(conflict.request().postDataJSON().decision).toBe("approve");
    expect(conflict.request().postDataJSON().scopeVersion === before.scopeVersion).toBe(true);
    await expect(previewDialog.getByRole("alert").filter({ hasText: "范围已更新，请重新预览" })).toBeVisible();
    await expect(previewDialog.getByRole("button", { name: "确认转入", exact: true })).toHaveCount(0);
    await expectTaskDenied(newReader, taskPath);
    expect((await oldReader.request.get(researchUrl(`/api${taskPath}`))).status()).toBe(200);

    const refreshed = apiResponse(advisor, requestPath + "/preview", "POST");
    await previewDialog.getByRole("button", { name: "重新预览", exact: true }).click();
    const nextPreview = await refreshed;
    expect(nextPreview.status()).toBe(200);
    const after = await nextPreview.json();
    expect(after).toMatchObject({ logCount: 2, logVersionCount: 3, attachmentCount: 3 });
    expect(after.topicTitle).toBe(renamedTopic);
    expect(after.scopeVersion !== before.scopeVersion).toBe(true);
    await expect(previewDialog.getByText(renamedTopic, { exact: true })).toBeVisible();
    await expect(previewDialog.getByText(data.target.title, { exact: true })).toHaveCount(0);
    await expect(previewDialog.getByText("2 条日志 · 3 份日志版本 · 3 份附件", { exact: true })).toBeVisible();
    const decided = apiResponse(advisor, requestPath + "/decision", "POST");
    await previewDialog.getByRole("button", { name: "确认转入", exact: true }).click();
    const approval = await decided;
    expect(approval.status()).toBe(200);
    expect(await approval.json()).toEqual({ id, state: "approved" });
    expect(approval.request().postDataJSON().decision).toBe("approve");
    expect(approval.request().postDataJSON().scopeVersion === after.scopeVersion).toBe(true);
    await expect(inbox.getByText("该申请已处理或当前无法查看", { exact: true })).toBeVisible();
    await inbox.getByRole("button", { name: "返回科研工作台", exact: true }).click();
    await expect(advisor).toHaveURL(researchUrl("/research"));
  });

  await test.step("目标课题组员直接读版本和两类附件，原课题组员重访旧链接失权", async () => {
    await newReader.goto(researchUrl(targetPath));
    await newReader.getByRole("link", { name: data.task.title, exact: true }).click();
    await expect(newReader.getByRole("heading", { name: data.task.title, exact: true })).toBeVisible();
    await expect(newReader.getByText(data.versions[1], { exact: true })).toBeVisible();
    await expect(newReader.getByText(data.newLog, { exact: true })).toBeVisible();
    await expect(newReader.getByRole("link", { name: data.source.title, exact: true })).toHaveCount(0);

    await newReader.locator(`#log-${data.logId}`).getByRole("button", { name: "历史版本", exact: true }).click();
    const history = newReader.getByRole("dialog", { name: "日志历史版本", exact: true });
    await history.getByRole("combobox").click();
    await newReader.getByRole("option", { name: /^v1 · / }).click();
    await expect(history.getByText(data.versions[0], { exact: true })).toBeVisible();
    await expect(history.getByRole("button", { name: "删除此版本", exact: true })).toHaveCount(0);
    await history.getByText("关闭", { exact: true }).click();
    for (const file of data.files) await downloadFrom(newReader, file);

    await expectTaskDenied(oldReader, taskPath);
    await expect(oldReader.getByRole("heading", { name: data.task.title, exact: true })).toHaveCount(0);
    for (const path of [
      ...data.files.map((file) => file.url), data.retiredUrl,
      `/api${taskPath}/logs/${data.logId}/versions`,
    ]) {
      const response = await oldReader.request.get(researchUrl(path));
      expect(response.status()).toBe(404);
      expect(await response.json()).toMatchObject({ code: "NOT_FOUND" });
    }
    await oldReader.goto(researchUrl(sourcePath));
    await expect(oldReader.getByRole("heading", { name: data.source.title, exact: true })).toBeVisible();
    await expect(oldReader.getByRole("link", { name: data.task.title, exact: true })).toHaveCount(0);
  });
});
