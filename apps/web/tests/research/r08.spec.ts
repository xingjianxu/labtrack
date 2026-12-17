import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { expect, type Page } from "@playwright/test";
import { researchData, researchUrl, test } from "./fixtures";

type RecordLink = { id: string; title: string };
type Task = RecordLink & { version: number };
type Person = { id: string; name: string };
type FileLink = { url: string; filename: string; sha256: string };
type Fixture = {
  topic: RecordLink;
  task: Task;
  ongoing: Task;
  reader: Person;
  owner: Person;
  inactive: Person;
  journalDay: string;
  logId: string;
  versions: [string, string];
  files: FileLink[];
};

function responseFor(page: Page, path: string, method = "GET") {
  return page.waitForResponse((response) => response.url() === researchUrl(path) && response.request().method() === method);
}

async function downloadFrom(page: Page, file: FileLink) {
  const link = page.getByRole("link", { name: file.filename, exact: true });
  await expect(link).toHaveAttribute("href", file.url);
  const [download] = await Promise.all([page.waitForEvent("download"), link.click()]);
  expect(download.suggestedFilename()).toBe(file.filename);
  const downloadedPath = await download.path();
  expect(createHash("sha256").update(await readFile(downloadedPath)).digest("hex")).toBe(file.sha256);
}

async function expectNoWriteControls(page: Page) {
  for (const name of [
    "开始任务", "提交验收", "更改状态", "编辑任务", "调整课题归属", "申请改期", "新增日志",
    "编辑日志", "删除日志", "上传学生附件", "上传参考文件", "替换", "撤下",
  ]) {
    await expect(page.getByRole("button", { name, exact: true })).toHaveCount(0);
  }
}

test("成员读取历史和附件，转派、移出和毕业即时重算旧标签页权限", async ({ researchPage }) => {
  test.setTimeout(90_000);
  const data = researchData<Fixture>();
  const advisor = await researchPage("advisor");
  const reader = await researchPage("browser_reader");
  const owner = await researchPage("student");
  for (const page of [advisor, reader, owner]) page.setDefaultTimeout(12_000);
  const topicPath = `/topics/${data.topic.id}`;
  const members = `/api${topicPath}/members`;
  const taskPath = `/tasks/${data.task.id}`;
  const ongoing = `/tasks/${data.ongoing.id}`;

  const hidden = responseFor(reader, `/api${topicPath}`);
  await reader.goto(researchUrl(topicPath));
  expect((await hidden).status()).toBe(404);
  await expect(reader.getByRole("alert").filter({ hasText: "不存在" })).toBeVisible();

  await advisor.goto(researchUrl(topicPath));
  await advisor.getByRole("button", { name: "新增成员", exact: true }).click();
  const addDialog = advisor.getByRole("dialog", { name: "新增成员", exact: true });
  await addDialog.getByRole("combobox").click();
  await advisor.getByRole("option", { name: data.reader.name, exact: true }).click();
  const addedPreview = responseFor(advisor, `${members}/preview`, "POST");
  await addDialog.getByRole("button", { name: "预览", exact: true }).click();
  const preview = await addedPreview;
  expect(preview.status()).toBe(200);
  const { memberIds, inactiveMembers, taskIds, logCount, logVersionCount, attachmentCount } = await preview.json();
  expect({ memberIds, inactiveMembers, taskIds, logCount, logVersionCount, attachmentCount }).toEqual({
    memberIds: [data.owner.id, data.reader.id].sort(),
    inactiveMembers: [data.inactive],
    taskIds: [data.task.id, data.ongoing.id].sort(),
    logCount: 1,
    logVersionCount: 2,
    attachmentCount: 2,
  });
  const affected = addDialog.getByRole("list", { name: "涉及任务", exact: true });
  await expect(affected.getByText(`${data.task.title} · v${data.task.version}`, { exact: true })).toBeVisible();
  await expect(affected.getByText(`${data.ongoing.title} · v${data.ongoing.version}`, { exact: true })).toBeVisible();
  await expect(addDialog.getByText("资格恢复后可访问", { exact: true })).toBeVisible();
  await expect(addDialog.getByRole("link", { name: data.inactive.name, exact: true })).toBeVisible();
  const addConfirmed = responseFor(advisor, members, "POST");
  await addDialog.getByRole("button", { name: "确认加入", exact: true }).click();
  const confirmation = await addConfirmed;
  expect(confirmation.status()).toBe(200);
  expect(await confirmation.json()).toEqual(expect.arrayContaining([{ id: data.reader.id, name: data.reader.name }]));

  await reader.goto(researchUrl("/topics"));
  await reader.getByPlaceholder("搜索课题名称", { exact: true }).fill(data.topic.title);
  await reader.getByRole("link", { name: data.topic.title, exact: true }).click();
  await expect(reader.getByRole("heading", { name: data.topic.title, exact: true })).toBeVisible();
  await expect(reader.getByRole("button", { name: "新增成员", exact: true })).toHaveCount(0);
  const privateLookup = responseFor(reader, `/api${ongoing}/journal-links`);
  await reader.getByRole("link", { name: data.ongoing.title, exact: true }).click();
  const privateLookupResponse = await privateLookup;
  expect(privateLookupResponse.status()).toBe(200);
  expect(await privateLookupResponse.json()).toEqual([]);
  const journalLabel = `实验日志 ${data.journalDay}`;
  await expect(reader.getByRole("link", { name: journalLabel, exact: true })).toHaveCount(0);
  await reader.goto(researchUrl(topicPath));
  await reader.getByRole("link", { name: data.task.title, exact: true }).click();
  await expect(reader.getByRole("heading", { name: data.task.title, exact: true })).toBeVisible();
  await expect(reader.getByText(data.versions[1], { exact: true })).toBeVisible();

  await reader.getByRole("button", { name: "历史版本", exact: true }).click();
  const history = reader.getByRole("dialog", { name: "日志历史版本", exact: true });
  await expect(history.getByText(data.versions[1], { exact: true })).toBeVisible();
  await history.getByRole("combobox").click();
  await reader.getByRole("option", { name: /^v1 · / }).click();
  await expect(history.getByText(data.versions[0], { exact: true })).toBeVisible();
  await expect(history.getByRole("button", { name: "删除此版本", exact: true })).toHaveCount(0);
  await history.getByText("关闭", { exact: true }).click();
  for (const file of data.files) await downloadFrom(reader, file);
  await expectNoWriteControls(reader);

  await reader.goto(researchUrl("/tasks"));
  await reader.getByPlaceholder("搜索任务标题", { exact: true }).fill(data.task.title);
  await expect(reader.getByRole("link", { name: data.ongoing.title, exact: true })).toHaveCount(0);
  await reader.getByRole("link", { name: data.task.title, exact: true }).click();
  await expect(reader.getByRole("heading", { name: data.task.title, exact: true })).toBeVisible();

  // Keep the original execution page open as the advisor changes its assignee.
  await owner.goto(researchUrl(ongoing));
  const ownerJournal = `/journals?${new URLSearchParams({ studentId: data.owner.id, date: data.journalDay })}`;
  await expect(owner.getByRole("link", { name: journalLabel, exact: true })).toHaveAttribute("href", ownerJournal);
  await expect(owner.getByRole("button", { name: "开始任务", exact: true })).toBeVisible();
  await advisor.goto(researchUrl(ongoing));
  await advisor.getByRole("button", { name: "转派任务", exact: true }).click();
  const transfer = advisor.getByRole("dialog", { name: "转派任务", exact: true });
  await transfer.getByRole("combobox").click();
  await advisor.getByRole("option", { name: data.reader.name, exact: true }).click();
  const reassigned = responseFor(advisor, `/api${ongoing}/reassign`, "POST");
  await transfer.getByRole("button", { name: "转派任务", exact: true }).click();
  const handoff = await reassigned;
  expect(handoff.status()).toBe(200);
  expect(await handoff.json()).toMatchObject({ task: { assignee: { id: data.reader.id }, topicId: data.topic.id } });

  const staleWrite = responseFor(owner, `/api${ongoing}/status`, "POST");
  await owner.getByRole("button", { name: "开始任务", exact: true }).click();
  const deniedWrite = await staleWrite;
  expect(deniedWrite.status()).toBe(403);
  expect(await deniedWrite.json()).toMatchObject({ code: "FORBIDDEN" });
  await owner.reload();
  await expect(owner.getByRole("heading", { name: data.ongoing.title, exact: true })).toBeVisible();
  await expect(owner.getByRole("link", { name: journalLabel, exact: true })).toHaveAttribute("href", ownerJournal);
  await expectNoWriteControls(owner);

  // Hand back the open task so the membership removal itself needs no handoff.
  await advisor.getByRole("button", { name: "转派任务", exact: true }).click();
  await transfer.getByRole("combobox").click();
  await advisor.getByRole("option", { name: data.owner.name, exact: true }).click();
  const handedBack = responseFor(advisor, `/api${ongoing}/reassign`, "POST");
  await transfer.getByRole("button", { name: "转派任务", exact: true }).click();
  expect((await handedBack).status()).toBe(200);
  await advisor.goto(researchUrl(topicPath));
  await advisor.getByRole("button", { name: `移出 ${data.reader.name}`, exact: true }).click();
  const removeDialog = advisor.getByRole("dialog", { name: "移出成员", exact: true });
  const removePreview = responseFor(advisor, `${members}/preview`, "POST");
  await removeDialog.getByRole("button", { name: "预览", exact: true }).click();
  expect((await removePreview).status()).toBe(200);
  const removed = responseFor(advisor, members, "POST");
  await removeDialog.getByRole("button", { name: "确认移出", exact: true }).click();
  const removal = await removed;
  expect(removal.status()).toBe(200);
  expect(await removal.json()).toEqual([{ id: data.owner.id, name: data.owner.name }]);

  const revoked = await reader.evaluate(async ({ paths, statusPath, version }) => {
    const files = await Promise.all(paths.map(async (path) => (await fetch(path, { cache: "no-store" })).status));
    const write = await fetch(statusPath, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ version, status: "in_progress" }),
    });
    return { files, status: write.status, body: await write.json() };
  }, { paths: data.files.map(({ url }) => url), statusPath: `/api${ongoing}/status`, version: data.ongoing.version });
  expect(revoked).toMatchObject({ files: [404, 404], status: 404, body: { code: "NOT_FOUND" } });

  const oldTask = responseFor(reader, `/api${taskPath}`);
  await reader.reload();
  expect((await oldTask).status()).toBe(404);
  await expect(reader.getByRole("alert").filter({ hasText: "不存在" })).toBeVisible();
  for (const file of data.files) {
    await expect(reader.getByRole("link", { name: file.filename, exact: true })).toHaveCount(0);
  }

  await reader.goto(researchUrl("/tasks"));
  await reader.getByPlaceholder("搜索任务标题", { exact: true }).fill(data.task.title);
  await expect(reader.getByText("暂无任务", { exact: true })).toBeVisible();
  await expect(reader.getByRole("link", { name: data.task.title, exact: true })).toHaveCount(0);

  await owner.reload();
  await expect(owner.getByRole("button", { name: "开始任务", exact: true })).toBeVisible();
  await advisor.goto(researchUrl(`/people/${data.owner.id}`));
  await advisor.getByRole("button", { name: "办理离组", exact: true }).click();
  const departure = advisor.getByRole("dialog", { name: `办理离组 · ${data.owner.name}`, exact: true });
  await departure.getByRole("combobox").click();
  await advisor.getByRole("option", { name: "毕业", exact: true }).click();
  const graduated = responseFor(advisor, `/api/people/${data.owner.id}/departure`, "POST");
  await departure.getByRole("button", { name: "办理离组", exact: true }).click();
  expect((await graduated).status()).toBe(204);

  const departedWrite = responseFor(owner, `/api${ongoing}/status`, "POST");
  await owner.getByRole("button", { name: "开始任务", exact: true }).click();
  expect((await departedWrite).status()).toBe(403);
  const oldDownload = await owner.evaluate(async (path) => (await fetch(path, { cache: "no-store" })).status,
    data.files[0].url);
  expect(oldDownload).toBe(404);
});
