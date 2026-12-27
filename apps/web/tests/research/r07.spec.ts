import { expect, type APIResponse, type Locator, type Page } from "@playwright/test";
import { openGroupedNav, researchData, researchUrl, test } from "./fixtures";

test.use({ actionTimeout: 10_000 });

type Task = { id: string; title: string };
type JournalFixture = {
  studentId: string;
  studentName: string;
  today: string;
  expiredDay: string;
  expiredRevision: number;
  taskA: Task;
  taskB: Task;
  foreignTitle: string;
  body: string;
  comment: string;
};

const journalPath = (id: string, date: string) => `/journals?studentId=${id}&date=${date}`;
const journalApi = (id: string, date: string) => researchUrl(`/api/journals/${id}/${date}`);
const bodyEditor = (page: Page) => page.getByRole("textbox", { name: "实验日志正文", exact: true });
const taskLink = (page: Page, task: Task) => page.getByRole("link", { name: task.title, exact: true });
const editLinks = (page: Page) => page.getByRole("button", { name: "关联任务", exact: true });

function waitForPut(page: Page, url: string) {
  return page.waitForResponse((response) => response.url().split("?")[0] === url && response.request().method() === "PUT");
}

async function openTaskPicker(page: Page) {
  await editLinks(page).click();
  const dialog = page.getByRole("dialog", { name: "关联任务", exact: true });
  await expect(dialog).toBeVisible();
  return dialog;
}

async function selectTask(dialog: Locator, task: Task) {
  const picker = dialog.getByRole("textbox", { name: "搜索可关联任务", exact: true });
  await picker.fill(task.title);
  await dialog.getByRole("checkbox", { name: task.title, exact: true }).check();
}

async function expectSavedLinks(page: Page, url: string, tasks: Task[]) {
  const saved = await page.request.get(url);
  expect(saved.status()).toBe(200);
  const { taskIds } = await saved.json() as { taskIds: string[] };
  expect(taskIds.sort()).toEqual(tasks.map((task) => task.id).sort());
}

test("学生多选和解除关联，自动保存与 Ctrl+S 重叠时正文和关联均保留", async ({ researchPage }) => {
  test.setTimeout(60_000);
  const data = researchData<JournalFixture>();
  const student = await researchPage("student");
  const entry = journalApi(data.studentId, data.today);
  const links = `${entry}/tasks`;
  await student.clock.install();
  await student.goto(researchUrl("/"));
  await openGroupedNav(student, "过程记录", "实验日志");
  await expect(student).toHaveURL((url) => url.pathname === "/journals");

  await test.step("跨页选择两项本人任务，刷新后仍能从关联跳转", async () => {
    const dialog = await openTaskPicker(student);
    const picker = dialog.getByRole("textbox", { name: "搜索可关联任务", exact: true });
    await picker.fill(data.foreignTitle);
    await expect(student.getByText("没有符合条件的任务", { exact: true })).toBeVisible();
    await expect(student.getByRole("checkbox", { name: data.foreignTitle, exact: true })).toHaveCount(0);
    await picker.clear();
    await dialog.getByRole("checkbox", { name: data.taskB.title, exact: true }).check();
    await dialog.getByRole("navigation", { name: "分页", exact: true }).getByRole("button", { name: "下一页" }).click();
    await dialog.getByRole("checkbox", { name: data.taskA.title, exact: true }).check();
    await expect(dialog.getByText("已选 2 项", { exact: true })).toBeVisible();
    const written = waitForPut(student, links);
    await dialog.getByRole("button", { name: "保存关联", exact: true }).click();
    expect((await written).status()).toBe(200);
    await expect(dialog).toBeHidden();
    await expectSavedLinks(student, links, [data.taskA, data.taskB]);

    await student.reload();
    await expect(taskLink(student, data.taskA)).toBeVisible();
    await expect(taskLink(student, data.taskB)).toBeVisible();
    await taskLink(student, data.taskA).click();
    await expect(student).toHaveURL(researchUrl(`/tasks/${data.taskA.id}`));
    await student.goBack();
    await expect(taskLink(student, data.taskB)).toBeVisible();
  });

  await test.step("自动保存未完成时按 Ctrl+S 并提交解除关联", async () => {
    let releaseBody: () => void = () => {};
    const holdBody = new Promise<void>((resolve) => { releaseBody = resolve; });
    let bodyRequests = 0;
    const readsAfterSave: string[] = [];
    student.on("request", (request) => {
      if (bodyRequests && request.method() === "GET") readsAfterSave.push(new URL(request.url()).pathname);
    });
    await student.route(entry, async (route) => {
      if (route.request().method() === "PUT") {
        bodyRequests += 1;
        await holdBody;
      }
      await route.continue();
    });
    await student.clock.pauseAt(await student.evaluate(() => Date.now() + 1_000));
    try {
      const heading = bodyEditor(student).getByText("过程记录", { exact: true });
      await heading.click();
      await student.keyboard.press("End");
      await student.keyboard.insertText(data.body);
      await expect(bodyEditor(student)).toContainText(data.body);

      const dialog = await openTaskPicker(student);
      await dialog.getByRole("button", { name: `移除 ${data.taskB.title}`, exact: true }).click();
      const started = student.waitForRequest((request) => request.url() === entry && request.method() === "PUT");
      const bodyWritten = waitForPut(student, entry);
      const linksWritten = waitForPut(student, links);
      await student.clock.runFor(3_100);
      expect(JSON.stringify((await started).postDataJSON())).toContain(data.body);
      await student.keyboard.press("Control+s");
      const submit = dialog.getByRole("button", { name: "保存关联", exact: true }).click();
      await student.clock.runFor(250);
      releaseBody();
      await submit;
      const [bodyResponse, linkResponse] = await Promise.all([bodyWritten, linksWritten]);
      expect(bodyResponse.status()).toBe(200);
      expect(linkResponse.status()).toBe(200);
      const bodyRevision = (await bodyResponse.json()).revision;
      expect(linkResponse.request().postDataJSON()).toEqual({ revision: bodyRevision, taskIds: [data.taskA.id] });
      await expect(dialog).toBeHidden();
      await student.clock.runFor(3_100);
      expect(bodyRequests).toBe(1);
      expect(readsAfterSave).not.toContain("/api/tasks");
      expect(readsAfterSave).not.toContain("/api/journals");
    } finally {
      releaseBody();
      await student.clock.resume();
    }
    await expectSavedLinks(student, links, [data.taskA]);
    await student.reload();
    await expect(taskLink(student, data.taskA)).toBeVisible();
    await expect(taskLink(student, data.taskB)).toHaveCount(0);
    await expect(bodyEditor(student)).toContainText(data.body);
  });
});

test("补写到期仅能查看关联，重访旧链接时执行当前身份的授权", async ({ researchPage }) => {
  test.setTimeout(45_000);
  const data = researchData<JournalFixture>();
  const oldPath = researchUrl(journalPath(data.studentId, data.expiredDay));
  const entry = journalApi(data.studentId, data.expiredDay);
  const student = await researchPage("student");
  await student.goto(oldPath);
  await expect(student.getByText("已锁定", { exact: true })).toBeVisible();
  await expect(editLinks(student)).toHaveCount(0);
  await expect(taskLink(student, data.taskA)).toBeVisible();
  await expect(student.getByText(data.comment, { exact: true })).toBeVisible();

  const deniedWrite = await student.request.put(`${entry}/tasks`, {
    headers: { Origin: new URL(entry).origin },
    data: { revision: data.expiredRevision, taskIds: [] },
  });
  expect(deniedWrite.status()).toBe(409);
  expect(await deniedWrite.json()).toMatchObject({ code: "JOURNAL_STATE_CONFLICT" });
  await expectSavedLinks(student, `${entry}/tasks`, [data.taskA]);

  const other = await researchPage("other");
  await other.goto(oldPath);
  await expect(other.getByText("记录不存在", { exact: true })).toBeVisible();
  await expect(taskLink(other, data.taskA)).toHaveCount(0);
  await expect(other.getByText(data.comment, { exact: true })).toHaveCount(0);
  await expect(other.getByText(data.body, { exact: true })).toHaveCount(0);
  expect((await other.request.get(`${entry}/tasks`)).status()).toBe(404);

  const admin = await researchPage("admin");
  await admin.goto(researchUrl(`/people/${data.studentId}/account`));
  await admin.getByRole("button", { name: "切换至此身份", exact: true }).click();
  await expect(admin.getByText(`正在代办 ${data.studentName}`, { exact: false })).toBeVisible();
  await admin.goto(oldPath);
  await expect(taskLink(admin, data.taskA)).toBeVisible();
  await expect(admin.getByText(data.comment, { exact: true })).toBeVisible();
  await admin.getByRole("button", { name: "退出切换", exact: true }).click();
  await expect(admin.getByRole("button", { name: "退出切换", exact: true })).toHaveCount(0);
  await admin.goto(oldPath);
  await expect(admin.getByText("仅在组学生和导师可使用实验日志", { exact: true })).toBeVisible();
  await expect(taskLink(admin, data.taskA)).toHaveCount(0);
  await expect(admin.getByText(data.comment, { exact: true })).toHaveCount(0);
  expect((await admin.request.get(`${entry}/tasks`)).status()).toBe(403);
});

test("刷新后提交旧的关联选择时保留另一会话的改动", async ({ researchPage }) => {
  test.setTimeout(45_000);
  const data = researchData<JournalFixture>();
  const day = researchUrl(journalPath(data.studentId, data.today));
  const entry = journalApi(data.studentId, data.today);
  const links = `${entry}/tasks`;
  const first = await researchPage("student");
  const initial = await first.request.get(entry);
  expect(initial.status()).toBe(200);
  const seeded = await first.request.put(links, {
    headers: { Origin: new URL(entry).origin },
    data: { revision: (await initial.json()).revision, taskIds: [data.taskA.id] },
  });
  expect(seeded.status()).toBe(200);
  await first.goto(day);
  const staleDialog = await openTaskPicker(first);
  await selectTask(staleDialog, data.taskB);

  const second = await researchPage("admin");
  await second.goto(researchUrl(`/people/${data.studentId}/account`));
  await second.getByRole("button", { name: "切换至此身份", exact: true }).click();
  await expect(second.getByRole("button", { name: "退出切换", exact: true })).toBeVisible();
  await second.goto(day);
  const currentDialog = await openTaskPicker(second);
  await currentDialog.getByRole("button", { name: `移除 ${data.taskA.title}`, exact: true }).click();
  await selectTask(currentDialog, data.taskB);
  const written = waitForPut(second, links);
  await currentDialog.getByRole("button", { name: "保存关联", exact: true }).click();
  const response = await written;
  expect(response.status()).toBe(200);
  const { revision } = await response.json() as { revision: number };

  const refreshed = first.waitForResponse((received) => received.url() === entry && received.request().method() === "GET");
  // Refresh through the page's focus handler while leaving its dialog and draft open.
  await first.evaluate(() => window.dispatchEvent(new Event("focus")));
  expect(await (await refreshed).json()).toMatchObject({ revision });
  await expect(first.locator(`a[href="/tasks/${data.taskA.id}"]`)).toHaveCount(0);
  await expect(first.locator(`a[href="/tasks/${data.taskB.id}"]`)).toHaveCount(1);
  for (const { title } of [data.taskA, data.taskB]) {
    await expect(staleDialog.getByRole("button", { name: `移除 ${title}`, exact: true })).toBeVisible();
  }

  await staleDialog.getByRole("button", { name: "保存关联", exact: true }).click();
  await expect.soft(staleDialog.getByRole("alert")).toContainText("日志已在其他会话更新");
  await expectSavedLinks(first, links, [data.taskB]);
  await staleDialog.getByRole("button", { name: "取消", exact: true }).click();
  const reopened = await openTaskPicker(first);
  await expect(reopened.getByRole("button", { name: `移除 ${data.taskA.title}`, exact: true })).toHaveCount(0);
  await expect(reopened.getByRole("button", { name: `移除 ${data.taskB.title}`, exact: true })).toBeVisible();
});

test("关联保存进行中按 Ctrl+S，正文等到新修订号再写入", async ({ researchPage }) => {
  test.setTimeout(45_000);
  const data = researchData<JournalFixture>();
  const student = await researchPage("student");
  const entry = journalApi(data.studentId, data.today);
  const links = `${entry}/tasks`;
  const addition = "R07 关联返回后由快捷键保存的正文";
  const initial = await student.request.get(entry);
  expect(initial.status()).toBe(200);
  const seeded = await student.request.put(links, {
    headers: { Origin: new URL(entry).origin },
    data: { revision: (await initial.json()).revision, taskIds: [data.taskA.id] },
  });
  expect(seeded.status()).toBe(200);
  const baseRevision = (await seeded.json()).revision;

  let releaseLinks: () => void = () => {};
  const holdLinks = new Promise<void>((resolve) => { releaseLinks = resolve; });
  let markLinksSaved: (response: APIResponse) => void = () => {};
  const linksSavedOnServer = new Promise<APIResponse>((resolve) => { markLinksSaved = resolve; });
  await student.route(links + "?includeTasks=true", async (route) => {
    if (route.request().method() !== "PUT") {
      await route.continue();
      return;
    }
    const response = await route.fetch();
    markLinksSaved(response);
    await holdLinks;
    await route.fulfill({ response });
  });
  let bodyRequests = 0;
  student.on("request", (request) => {
    if (request.url() === entry && request.method() === "PUT") bodyRequests += 1;
  });

  await student.clock.install();
  await student.goto(researchUrl(journalPath(data.studentId, data.today)));
  // The editor chunk must be mounted before freezing animation frames and autosave timers.
  await expect(bodyEditor(student).getByText("关键结果", { exact: true })).toBeVisible();
  await student.clock.pauseAt(await student.evaluate(() => Date.now() + 1_000));
  try {
    await bodyEditor(student).getByText("关键结果", { exact: true }).click();
    await student.keyboard.press("End");
    await student.keyboard.insertText(addition);
    await expect(bodyEditor(student)).toContainText(addition);

    const dialog = await openTaskPicker(student);
    await selectTask(dialog, data.taskB);
    const linksWritten = waitForPut(student, links);
    const bodyWritten = waitForPut(student, entry);
    await dialog.getByRole("button", { name: "保存关联", exact: true }).click();
    const heldResponse = await linksSavedOnServer;
    expect(heldResponse.status()).toBe(200);
    const linkRevision = (await heldResponse.json()).revision;
    expect(linkRevision).toBe(baseRevision + 1);
    await student.keyboard.press("Control+s");
    await student.clock.runFor(250);
    expect(bodyRequests).toBe(0);

    releaseLinks();
    const [linkResponse, bodyResponse] = await Promise.all([linksWritten, bodyWritten]);
    expect(linkResponse.status()).toBe(200);
    expect(bodyResponse.status()).toBe(200);
    expect(bodyResponse.request().postDataJSON()).toMatchObject({ revision: linkRevision });
    expect(await bodyResponse.json()).toMatchObject({ revision: linkRevision + 1 });
    expect(bodyRequests).toBe(1);
    await expect(dialog).toBeHidden();
  } finally {
    releaseLinks();
    await student.clock.resume();
  }

  await expectSavedLinks(student, links, [data.taskA, data.taskB]);
  await student.reload();
  await expect(taskLink(student, data.taskA)).toBeVisible();
  await expect(taskLink(student, data.taskB)).toBeVisible();
  await expect(bodyEditor(student)).toContainText(addition);
});

test("关联弹窗刷新后屏蔽已转派任务，并要求重新打开", async ({ researchPage }) => {
  test.setTimeout(45_000);
  const data = researchData<JournalFixture>();
  const student = await researchPage("student");
  const advisor = await researchPage("advisor");
  const other = await researchPage("other");
  const tasks = researchUrl("/api/tasks");
  const links = `${journalApi(data.studentId, data.today)}/tasks`;
  const created = await advisor.request.post(tasks, {
    headers: { Origin: new URL(tasks).origin },
    data: { assigneeId: data.studentId, title: "R07 弹窗期间转派的任务" },
  });
  expect(created.status()).toBe(201);
  const { task } = await created.json() as { task: Task };
  const successorSession = await other.request.get(researchUrl("/api/session"));
  expect(successorSession.status()).toBe(200);
  const { effective: successor } = await successorSession.json() as { effective: { personId: string; name: string } };
  const before = await student.request.get(links);
  expect(before.status()).toBe(200);
  const beforeLinks = await before.json();

  let linkWrites = 0;
  student.on("request", (request) => {
    if (request.url().split("?")[0] === links && request.method() === "PUT") linkWrites += 1;
  });
  await student.goto(researchUrl(journalPath(data.studentId, data.today)));
  const staleDialog = await openTaskPicker(student);
  await selectTask(staleDialog, task);
  const selected = staleDialog.getByRole("button", { name: `移除 ${task.title}`, exact: true });
  await expect(selected).toBeVisible();

  await advisor.goto(researchUrl(`/tasks/${task.id}`));
  await advisor.getByRole("button", { name: "转派任务", exact: true }).click();
  const transfer = advisor.getByRole("dialog", { name: "转派任务", exact: true });
  await transfer.getByRole("combobox").click();
  await advisor.getByRole("option", { name: successor.name, exact: true }).click();
  const reassigned = advisor.waitForResponse((response) => response.request().method() === "POST"
    && response.url() === `${tasks}/${task.id}/reassign`);
  await transfer.getByRole("button", { name: "转派任务", exact: true }).click();
  const response = await reassigned;
  expect(response.status()).toBe(200);
  expect(await response.json()).toMatchObject({ task: { assignee: { id: successor.personId } } });

  const refreshed = student.waitForResponse((received) => new URL(received.url()).pathname.endsWith("/task-candidates") && received.request().method() === "GET");
  await student.evaluate(() => window.dispatchEvent(new Event("focus")));
  const refreshedTasks = await refreshed;
  expect(refreshedTasks.status()).toBe(200);
  expect((await refreshedTasks.json() as { selected: Task[] }).selected.some(({ id }) => id === task.id)).toBe(false);
  await expect(selected).toHaveCount(0);
  await expect.soft(staleDialog).not.toContainText(task.id);
  await expect(staleDialog.getByRole("status")).toContainText("请关闭后重新打开关联任务");
  await expect(staleDialog.getByRole("button", { name: "保存关联", exact: true })).toBeDisabled();
  expect(linkWrites).toBe(0);
  const after = await student.request.get(links);
  expect(after.status()).toBe(200);
  expect(await after.json()).toEqual(beforeLinks);

  await staleDialog.getByRole("button", { name: "取消", exact: true }).click();
  const reopened = await openTaskPicker(student);
  await reopened.getByRole("textbox", { name: "搜索可关联任务", exact: true }).fill(task.title);
  await expect(student.getByText("没有符合条件的任务", { exact: true })).toBeVisible();
  await expect(student.getByRole("checkbox", { name: task.title, exact: true })).toHaveCount(0);
});
