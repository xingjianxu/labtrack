import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { devices, expect, type Page } from "@playwright/test";
import { researchData, researchUrl, test } from "./fixtures";

type Person = { id: string; name: string };
type Task = { id: string; title: string };
type FileLink = { url: string; filename: string; sha256: string };
type Material = Task & { logId: string; versions: string[]; files: FileLink[] };
type Meeting = { presentationId: string; date: string };
type Purpose = "student_material" | "advisor_reference";
type Fixture = {
  student: Person;
  reader: Person;
  missing: Person;
  topic: Task & { goal: string; expected: string };
  historical: Material & { retainedFile: FileLink };
  ongoing: Material;
  independent: Task & { files: FileLink[] };
  journalDay: string;
  weekly: string;
  latestReport: string;
  latestVersion: number;
  submission: { submittedAt: string; dueAtSubmission: string; onTime: true; acceptedAt: null };
  pdfs: Record<Purpose, string>;
  texts: Record<"journal" | "comment" | "summary" | "early" | "later" | "other" | "correction", string>;
  meetings: {
    prior: Meeting;
    literature: Meeting;
    next: Meeting;
    oldDue: string;
    newDue: string;
    longTask: Task;
  };
};

const origin = () => new URL(researchUrl("/")).origin;
const taskPath = (task: Task) => `/tasks/${task.id}`;
const historyPath = (task: Material) => `/api${taskPath(task)}/logs/${task.logId}/versions`;
const topicPath = (data: Fixture) => `/topics/${data.topic.id}`;
const presentationPath = (meeting: Meeting) => `/presentations/${meeting.presentationId}`;
const sha256 = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");

function responseFor(page: Page, path: string, method = "GET") {
  return page.waitForResponse((response) =>
    new URL(response.url()).pathname === path && response.request().method() === method);
}

async function json<T>(page: Page, path: string, status = 200): Promise<T> {
  const response = await page.request.get(researchUrl(path));
  expect(response.status(), path).toBe(status);
  return await response.json() as T;
}

async function denied(page: Page, path: string, privateTexts: string[]) {
  const failure = await json<{ code: string }>(page, path, 404);
  expect(failure.code).toBe("NOT_FOUND");
  for (const text of privateTexts) expect(JSON.stringify(failure)).not.toContain(text);
}

async function downloadFrom(page: Page, file: FileLink) {
  const link = page.getByRole("link", { name: file.filename, exact: true });
  await expect(link).toHaveAttribute("href", file.url);
  const [download] = await Promise.all([page.waitForEvent("download"), link.click()]);
  expect(download.suggestedFilename()).toBe(file.filename);
  expect(sha256(await readFile(await download.path()))).toBe(file.sha256);
}

async function noWriteControls(page: Page) {
  const write = /^(新增成员|新增日志|编辑日志|删除日志|删除此版本|上传学生附件|上传参考文件|替换|撤下|编辑任务|转派任务|提交验收|开始任务)$/;
  await expect(page.getByRole("button", { name: write })).toHaveCount(0);
}

async function openFromTopic(page: Page, task: Task) {
  await page.getByRole("link", { name: task.title, exact: true }).click();
  await expect(page).toHaveURL(researchUrl(taskPath(task)));
  await expect(page.getByRole("heading", { name: task.title, exact: true })).toBeVisible();
}

async function readVersions(page: Page, material: Material) {
  const log = page.locator(`#log-${material.logId}`);
  await expect(log.getByText(material.versions.at(-1)!, { exact: true })).toBeVisible();
  await log.getByRole("button", { name: "历史版本", exact: true }).click();
  const history = page.getByRole("dialog", { name: "日志历史版本", exact: true });
  await expect(history.getByText(material.versions.at(-1)!, { exact: true })).toBeVisible();
  await history.getByRole("combobox").click();
  await page.getByRole("option", { name: /^v1 · / }).click();
  await expect(history.getByText(material.versions[0], { exact: true })).toBeVisible();
  await noWriteControls(page);
  await history.getByText("关闭", { exact: true }).click();
}

async function upload(page: Page, task: Task, purpose: Purpose, bytes: Buffer) {
  const label = purpose === "student_material" ? "上传学生附件" : "上传参考文件";
  const filename = `r20-browser-${purpose}.pdf`;
  await page.goto(researchUrl(taskPath(task)));
  await page.getByRole("button", { name: label, exact: true }).click();
  const dialog = page.getByRole("dialog", { name: label, exact: true });
  const uploading = responseFor(page, `/api/file-owners/task/${task.id}/${purpose}/files`, "POST");
  await dialog.locator("input[type=file]").setInputFiles({ name: filename, mimeType: "application/pdf", buffer: bytes });
  const response = await uploading;
  expect(response.status()).toBe(201);
  const result = await response.json() as { id: string; filename: string };
  expect(result.filename).toBe(filename);
  await expect(dialog).toHaveCount(0);
  return { url: `/api/files/${result.id}`, filename, sha256: sha256(bytes) };
}

async function addBrowserLog(owner: Page, task: Task): Promise<Material> {
  const versions = ["浏览器保存加入后的新日志", "浏览器修订加入后的日志"];
  await owner.goto(researchUrl(taskPath(task)));
  await owner.getByRole("button", { name: "新增日志", exact: true }).click();
  const add = owner.getByRole("dialog", { name: "新增日志", exact: true });
  await add.locator("[contenteditable=true]").fill(versions[0]);
  const adding = responseFor(owner, `/api${taskPath(task)}/logs`, "POST");
  await add.getByRole("button", { name: "保存日志", exact: true }).click();
  const added = await adding;
  expect(added.status()).toBe(201);
  const { id: logId } = await added.json() as { id: string };
  const log = owner.locator(`#log-${logId}`);
  await log.getByRole("button", { name: "编辑日志", exact: true }).click();
  const edit = owner.getByRole("dialog", { name: "编辑日志", exact: true });
  await edit.locator("[contenteditable=true]").fill(versions[1]);
  const editing = responseFor(owner, `/api${taskPath(task)}/logs/${logId}`, "PATCH");
  await edit.getByRole("button", { name: "保存日志", exact: true }).click();
  const updated = await editing;
  expect(updated.status()).toBe(200);
  expect(await updated.json()).toMatchObject({ version: 2, id: logId });
  return { ...task, logId, versions, files: [] };
}

async function privateLinks(page: Page, data: Fixture) {
  const journal = `/journals?${new URLSearchParams({ studentId: data.student.id, date: data.journalDay })}`;
  for (const [path, api, hidden] of [
    [journal, `/api/journals/${data.student.id}/${data.journalDay}`, [data.texts.journal, data.texts.comment]],
    [`/${data.weekly}`, `/api/${data.weekly}`, [data.texts.summary]],
  ] as const) {
    const deniedSource = responseFor(page, api);
    await page.goto(researchUrl(path));
    const response = await deniedSource;
    expect(response.status()).toBe(404);
    expect(await response.json()).toMatchObject({ code: "NOT_FOUND" });
    await expect(page.getByRole("alert")).toBeVisible();
    for (const text of hidden) {
      expect(await response.text()).not.toContain(text);
      await expect(page.getByText(text, { exact: true })).toHaveCount(0);
    }
  }
}

async function rejectFileReplacement(page: Page, task: Task, purpose: Purpose, file: FileLink, bytes: Buffer) {
  const fileId = file.url.split("/").at(-1);
  const replacing = `/api/file-owners/task/${task.id}/${purpose}/files/${fileId}?filename=forbidden.pdf`;
  const refused = await page.request.put(researchUrl(replacing), {
    headers: { Origin: origin(), "Content-Type": "application/pdf" }, data: bytes,
  });
  expect(refused.status()).toBe(403);
  expect(await refused.json()).toMatchObject({ code: "FORBIDDEN" });
}

async function verifyReadOnly(page: Page, task: Material, author: Person) {
  type History = { version: number; author: Person }[];
  const before = await json<History>(page, historyPath(task));
  const log = `/api${taskPath(task)}/logs/${task.logId}`;
  const result = await page.request.patch(researchUrl(log), {
    headers: { Origin: origin() },
    data: { version: 2, blocks: [{ type: "paragraph", content: [{ type: "text", text: "不允许换写正文" }] }] },
  });
  expect(result.status()).toBe(403);
  expect(await result.json()).toMatchObject({ code: "FORBIDDEN" });
  const after = await json<History>(page, historyPath(task));
  expect(after).toEqual(before);
  expect(after.map(({ version, author: entry }) => [version, entry.id])).toEqual([[1, author.id], [2, author.id]]);
}

test("中途加入的无任务协作者读取前后版本与附件，私密来源隔离，交接后旧链接失权", async ({ browser, researchPage }) => {
  test.setTimeout(120_000);
  const data = researchData<Fixture>();
  const [advisor, owner, reader] = await Promise.all(["advisor", "student", "browser_reader"].map(researchPage));
  const topic = topicPath(data);
  const members = `/api${topic}/members`;
  const confidential = Object.values(data.texts);
  await denied(reader, `/api${topic}`, [data.topic.title]);
  await denied(reader, `/api${taskPath(data.historical)}`, [data.historical.title]);
  await denied(reader, data.historical.files[0].url, [data.historical.files[0].filename]);

  await test.step("导师从课题预览并加入学生，学生在尚无个人任务时打开历史记录", async () => {
    await advisor.goto(researchUrl(topic));
    await advisor.getByRole("button", { name: "新增成员", exact: true }).click();
    const dialog = advisor.getByRole("dialog", { name: "新增成员", exact: true });
    await dialog.getByRole("combobox").click();
    await advisor.getByRole("option", { name: data.reader.name, exact: true }).click();
    const previewing = responseFor(advisor, `${members}/preview`, "POST");
    await dialog.getByRole("button", { name: "预览", exact: true }).click();
    const preview = await previewing;
    expect(preview.status()).toBe(200);
    expect(await preview.json()).toMatchObject({
      memberIds: expect.arrayContaining([data.reader.id]), taskIds: expect.arrayContaining([data.historical.id]),
      logVersionCount: expect.any(Number),
    });
    const confirming = responseFor(advisor, members, "POST");
    await dialog.getByRole("button", { name: "确认加入", exact: true }).click();
    expect((await confirming).status()).toBe(200);
    await reader.goto(researchUrl("/my-research"));
    await expect(reader.getByRole("region", { name: "到期任务", exact: true })).toContainText("暂无未结任务");
    const source = reader.getByRole("region", { name: "协作课题", exact: true })
      .getByRole("link", { name: data.topic.title, exact: true });
    await expect(source).toHaveAttribute("href", topic);
    await source.click();
    await expect(reader.getByText(data.topic.goal, { exact: true })).toBeVisible();
    await expect(reader.getByText(data.topic.expected, { exact: true })).toBeVisible();
    await expect(reader.getByText(/积分|完成率排名|综合评分/)).toHaveCount(0);
    await openFromTopic(reader, data.historical);
    await readVersions(reader, data.historical);
    for (const file of data.historical.files) await downloadFrom(reader, file);
    const retained = await reader.request.get(researchUrl(data.historical.retainedFile.url));
    expect(retained.status()).toBe(200);
    expect(sha256(await retained.body())).toBe(data.historical.retainedFile.sha256);
    await verifyReadOnly(reader, data.historical, data.student);
  });

  const newLog = await test.step("加入后作者在任务页面保存及修订日志，师生各上传一份真实 PDF", async () => {
    const material = await addBrowserLog(owner, data.ongoing);
    material.files = [
      await upload(owner, material, "student_material", Buffer.from(data.pdfs.student_material, "base64")),
      await upload(advisor, material, "advisor_reference", Buffer.from(data.pdfs.advisor_reference, "base64")),
    ];
    await reader.goto(researchUrl(topic));
    await openFromTopic(reader, material);
    await readVersions(reader, material);
    await verifyReadOnly(reader, material, data.student);
    await rejectFileReplacement(reader, material, "student_material", material.files[0],
      Buffer.from(data.pdfs.advisor_reference, "base64"));
    await rejectFileReplacement(reader, material, "advisor_reference", material.files[1],
      Buffer.from(data.pdfs.student_material, "base64"));
    for (const file of material.files) await downloadFrom(reader, file);
    expect(await json(reader, `/api${taskPath(material)}/journal-links`)).toEqual([]);
    for (const text of confidential) await expect(reader.getByText(text, { exact: true })).toHaveCount(0);
    await privateLinks(reader, data);
    return material;
  });

  await test.step("窄屏仍能通过课题打开日志和下载师生文件，身份与私密来源隔离", async () => {
    const context = await browser.newContext({
      ...devices["Pixel 7"],
      viewport: { width: 390, height: 844 },
      storageState: await reader.context().storageState(),
    });
    try {
      const narrow = await context.newPage();
      expect(await narrow.evaluate(() => navigator.maxTouchPoints)).toBeGreaterThan(0);
      expect(narrow.viewportSize()).toEqual({ width: 390, height: 844 });
      await narrow.goto(researchUrl(topic));
      await openFromTopic(narrow, newLog);
      await readVersions(narrow, newLog);
      for (const file of newLog.files) await downloadFrom(narrow, file);
      await privateLinks(narrow, data);
    } finally {
      await context.close();
    }
  });

  await test.step("移出之前每项未结任务必须选处理方式，移出后材料和通知源立即拒绝旧会话", async () => {
    const handoffs: Task[] = [];
    for (const title of ["交给原课题负责人继续", "解除归属留给退出学生"]) {
      const response = await advisor.request.post(researchUrl("/api/tasks"), {
        headers: { Origin: origin() }, data: { title, assigneeId: data.reader.id, topicId: data.topic.id },
      });
      expect(response.status()).toBe(201);
      handoffs.push((await response.json()).task);
    }
    const list = await json<{ items: { id: string; source: { id: string } | null }[] }>(reader, "/api/notifications");
    const receipt = list.items.find((item) => item.source?.id === handoffs[0].id);
    expect(receipt).toBeDefined();
    const notice = `/api/notifications/${receipt!.id}/source`;
    expect(await json(reader, notice)).toMatchObject({ kind: "task", id: handoffs[0].id });

    await reader.goto(researchUrl(topic));
    await openFromTopic(reader, data.historical);
    await advisor.goto(researchUrl(topic));
    await advisor.getByRole("button", { name: `移出 ${data.reader.name}`, exact: true }).click();
    const dialog = advisor.getByRole("dialog", { name: "移出成员", exact: true });
    const previewing = responseFor(advisor, `${members}/preview`, "POST");
    await dialog.getByRole("button", { name: "预览", exact: true }).click();
    const preview = await previewing;
    expect(preview.status()).toBe(200);
    expect((await preview.json()).handoffTaskIds).toEqual(handoffs.map(({ id }) => id).sort());
    const confirm = dialog.getByRole("button", { name: "确认移出", exact: true });
    await expect(confirm).toBeDisabled();
    for (const [index, label] of [data.student.name, "解除课题归属"].entries()) {
      await dialog.getByRole("combobox", { name: `任务交接 · ${handoffs[index].title}`, exact: true }).click();
      await advisor.getByRole("option", { name: label, exact: true }).click();
      if (index === 0) await expect(confirm).toBeDisabled();
    }
    const removing = responseFor(advisor, members, "POST");
    await confirm.click();
    expect((await removing).status()).toBe(200);
    expect(await json(advisor, `/api${taskPath(handoffs[0])}`)).toMatchObject({
      task: { assignee: { id: data.student.id }, topicId: data.topic.id },
    });
    expect(await json(reader, `/api${taskPath(handoffs[1])}`)).toMatchObject({
      task: { assignee: { id: data.reader.id }, topicId: null },
    });
    const reopening = responseFor(reader, `/api${taskPath(data.historical)}`);
    await reader.reload();
    expect((await reopening).status()).toBe(404);
    await expect(reader.getByRole("alert").filter({ hasText: "不存在" })).toBeVisible();
    for (const material of [data.historical, newLog]) {
      await denied(reader, historyPath(material), [...material.versions, material.title]);
      for (const file of material.files) await denied(reader, file.url, [file.filename]);
    }
    await denied(reader, data.historical.retainedFile.url, [data.historical.retainedFile.filename]);
    await denied(reader, notice, [handoffs[0].title, handoffs[0].id]);
    await privateLinks(reader, data);
    expect(await json(owner, historyPath(newLog))).toMatchObject([
      { version: 1, author: { id: data.student.id } }, { version: 2, author: { id: data.student.id } },
    ]);
    const other = await researchPage("other");
    await verifyReadOnly(other, newLog, data.student);
  });
});

test("导师在实际任务页面区分按期提交与跨日验收并保留提交时截止日期", async ({ researchPage }) => {
  const data = researchData<Fixture>();
  const advisor = await researchPage("advisor");
  const path = taskPath(data.independent);
  await advisor.goto(researchUrl(path));
  await expect(advisor.getByText("按期提交，等待验收", { exact: true })).toBeVisible();
  const submissions = advisor.getByRole("region", { name: "提交记录", exact: true });
  await expect(submissions.getByText("按期提交", { exact: true })).toBeVisible();
  await expect(submissions.getByText("验收时间", { exact: true })).toHaveCount(0);
  await advisor.getByRole("button", { name: "确认任务", exact: true }).click();
  const dialog = advisor.getByRole("dialog", { name: "确认任务", exact: true });
  await dialog.getByRole("combobox", { name: "处理方式", exact: true }).click();
  await advisor.getByRole("option", { name: "确认并验收", exact: true }).click();
  const accepting = responseFor(advisor, "/api/tasks/confirmations", "POST");
  await dialog.getByRole("button", { name: "确认并验收", exact: true }).click();
  const response = await accepting;
  expect(response.status()).toBe(200);
  const [detail] = await response.json();
  expect(detail.task.status).toBe("completed");
  expect(data.submission).toMatchObject({ onTime: true, acceptedAt: null });
  expect(detail.submissions).toEqual([{ ...data.submission, acceptedAt: detail.task.completedAt }]);
  expect(Date.parse(detail.task.completedAt) - Date.parse(data.submission.submittedAt)).toBeGreaterThan(86_400_000);
  await expect(submissions.getByText(data.submission.dueAtSubmission, { exact: true })).toBeVisible();
  await expect(submissions.locator("time[datetime]")).toHaveAttribute("datetime", detail.task.completedAt);
});

test("工作台与个人档案没有计分，保留纠正记录、原组会统计和改期前后期限", async ({ researchPage }) => {
  test.setTimeout(75_000);
  const data = researchData<Fixture>();
  const [advisor, owner, admin] = await Promise.all(["advisor", "student", "admin"].map(researchPage));
  const row = advisor.getByRole("row").filter({ has: advisor.locator(`a[href="/people/${data.student.id}"]`) });
  await advisor.goto(researchUrl("/students"));
  await advisor.getByRole("button", { name: "科研工作台", exact: true }).click();
  await expect(row).toHaveCount(1);
  await expect(advisor.getByRole("columnheader", { name: /积分|完成率|排名|评分/ })).toHaveCount(0);
  await expect(advisor.getByRole("row").filter({
    has: advisor.locator(`a[href="/people/${data.missing.id}"]`),
  })).toHaveCount(1);
  await row.getByRole("button", { name: `展开 ${data.student.name}`, exact: true }).click();
  await expect(advisor.getByText(data.texts.early, { exact: true })).toBeVisible();
  await expect(advisor.getByText(data.texts.other, { exact: true }).first()).toBeVisible();
  await expect(advisor.getByText(data.texts.later, { exact: true })).toHaveCount(0);
  await owner.goto(researchUrl(`/${data.latestReport}`));
  await expect(owner.getByText(data.texts.correction, { exact: false })).toBeVisible();
  const previous = await json<{ progress: unknown[] }>(owner, `/api/${data.latestReport}?version=${data.latestVersion}`);
  expect(previous.progress).toEqual(expect.arrayContaining([
    expect.objectContaining({ conclusion: data.texts.later, valid: true }),
  ]));

  const { prior, literature, next, oldDue, newDue, longTask } = data.meetings;
  await advisor.goto(researchUrl(presentationPath(next)));
  const recap = advisor.getByRole("region", { name: "会前回顾", exact: true });
  await expect(recap.getByRole("link", { name: "上次有效工作汇报", exact: true }))
    .toHaveAttribute("href", presentationPath(prior));
  await recap.getByRole("link", { name: "上次有效工作汇报", exact: true }).click();
  await expect(advisor.getByText("5 / 5 分", { exact: true })).toBeVisible();
  const decision = advisor.getByRole("region", { name: "组会决定", exact: true });
  await expect(decision.getByRole("link", { name: longTask.title, exact: true })).toBeVisible();
  await expect(decision.getByText(`原截止日 ${oldDue}`, { exact: true })).toBeVisible();
  await expect(decision.getByText(`当前截止日 ${newDue}`, { exact: true })).toBeVisible();
  await owner.goto(researchUrl("/meeting-stats"));
  await owner.getByRole("link", { name: `${literature.date} · 文献汇报 · 4分`, exact: true }).click();
  await expect(owner.getByText("4 / 5 分", { exact: true })).toBeVisible();

  type Session = { real: { accountId: string }; effective: { accountId: string; personId: string } };
  const readIdentity = () => json<Session>(admin, "/api/session");
  const original = await readIdentity();
  const restore = async () => {
    await admin.getByRole("button", { name: "退出切换", exact: true }).click();
    await expect(admin).toHaveURL(researchUrl("/students"));
    expect((await readIdentity()).effective.accountId).toBe(original.real.accountId);
  };
  try {
    for (const member of [data.student, data.reader]) {
      await admin.goto(researchUrl("/people"));
      const entry = admin.getByRole("row").filter({ has: admin.locator(`a[href="/people/${member.id}"]`) });
      await entry.getByRole("button", { name: "账号管理", exact: true }).hover();
      await admin.getByRole("menuitem", { name: "切换至此身份", exact: true }).click();
      await expect(admin.getByRole("button", { name: "退出切换", exact: true })).toBeVisible();
      expect((await readIdentity()).effective.personId).toBe(member.id);
      await admin.getByRole("button", { name: "我的科研", exact: true }).click();
      await expect(admin).toHaveURL(researchUrl("/my-research"));
      await expect(admin.getByText(/组内评分|完成率排名|综合评分|任务积分/)).toHaveCount(0);
      if (member.id === data.student.id) {
        await admin.goto(researchUrl(`/${data.weekly}`));
        await expect(admin.getByText(data.texts.summary, { exact: true })).toBeVisible();
      } else {
        await privateLinks(admin, data);
      }
      await restore();
    }
  } finally {
    if ((await readIdentity()).effective.accountId !== original.real.accountId) {
      const reset = await admin.request.delete(researchUrl("/api/session/impersonation"), { headers: { Origin: origin() } });
      expect(reset.status()).toBe(200);
      expect((await readIdentity()).effective.accountId).toBe(original.real.accountId);
    }
  }
});
