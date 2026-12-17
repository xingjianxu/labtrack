import { expect, type Locator, type Page } from "@playwright/test";
import { researchData, researchUrl, test } from "./fixtures";

type Fixture = {
  studentName: string;
  studentId: string;
  successorName: string;
  transferred: { task: string; topic: string; title: string; topicTitle: string; file: string; fileName: string };
  concurrentEdit: {
    task: string;
    version: number;
    previous: { id: string; title: string };
    replacement: { id: string; title: string };
  };
};

function responseFor(page: Page, path: string, method = "GET") {
  return page.waitForResponse(response => response.url() === researchUrl(path)
    && response.request().method() === method);
}

async function selectOption(page: Page, scope: Locator, label: string | undefined, option: string) {
  await scope.getByRole("combobox", label ? { name: label, exact: true } : {}).click();
  await page.getByRole("option", { name: option, exact: true }).click();
}

async function saveTask(page: Page, dialog: Locator, title: string) {
  await dialog.getByRole("textbox", { name: "标题", exact: true }).fill(title);
  await expect(dialog.getByRole("combobox", { name: "课题", exact: true })).toBeEnabled();
  const saved = responseFor(page, "/api/tasks", "POST");
  await dialog.getByRole("button", { name: "创建任务", exact: true }).click();
  const response = await saved;
  expect(response.status()).toBe(201);
  return (await response.json()).task;
}

test("从开题前独立任务开始，取消归类后关联、解除并转派", async ({ researchPage }) => {
  test.setTimeout(60_000);
  const { studentId, studentName, successorName } = researchData<Fixture>();
  const student = await researchPage("browser_student");
  const advisor = await researchPage("advisor");
  const successor = await researchPage("other");
  const title = "R05 浏览器开题前的独立实验任务";
  const topicTitle = "R05 浏览器新开的个人课题";

  await student.goto(researchUrl("/tasks"));
  await student.getByRole("button", { name: "新建任务", exact: true }).click();
  const created = await saveTask(student, student.getByRole("dialog", { name: "新建任务", exact: true }), title);
  expect(created).toMatchObject({ title, topicId: null, assignee: { id: studentId } });
  await expect(student.getByRole("heading", { name: title, exact: true })).toBeVisible();
  const taskPath = `/tasks/${created.id}`;

  await advisor.goto(researchUrl("/topics"));
  await advisor.getByRole("button", { name: "新建课题", exact: true }).click();
  const topicDialog = advisor.getByRole("dialog", { name: "新建课题", exact: true });
  await selectOption(advisor, topicDialog, "负责人", studentName);
  await topicDialog.getByRole("textbox", { name: "课题名称", exact: true }).fill(topicTitle);
  const topicCreated = responseFor(advisor, "/api/topics", "POST");
  await topicDialog.getByRole("button", { name: "创建课题", exact: true }).click();
  const topicResponse = await topicCreated;
  expect(topicResponse.status()).toBe(201);
  const topic = await topicResponse.json();
  expect(topic).toMatchObject({ ownerId: studentId, state: "active" });
  const topicPath = `/topics/${topic.id}`;
  await expect(advisor).toHaveURL(researchUrl(topicPath));

  await advisor.goto(researchUrl(taskPath));
  const manageTopic = advisor.getByRole("button", { name: "调整课题归属", exact: true });
  const change = advisor.getByRole("dialog", { name: "调整课题归属", exact: true });
  await manageTopic.click();
  await selectOption(advisor, change, "课题", topicTitle);
  await change.getByRole("button", { name: "取消", exact: true }).click();
  await expect(change).toHaveCount(0);
  const afterCancel = responseFor(advisor, `/api${taskPath}`);
  await advisor.reload();
  expect((await (await afterCancel).json()).task).toMatchObject({ topicId: null, version: created.version });

  await manageTopic.click();
  await selectOption(advisor, change, "课题", topicTitle);
  const linked = responseFor(advisor, `/api${taskPath}/topic`, "POST");
  await change.getByRole("button", { name: "保存", exact: true }).click();
  const linkedResponse = await linked;
  expect(linkedResponse.status()).toBe(200);
  expect((await linkedResponse.json()).task).toMatchObject({ id: created.id, topicId: topic.id });
  const history = advisor.getByRole("region", { name: "课题归属历史", exact: true });
  await expect(history.getByRole("link", { name: topicTitle, exact: true })).toBeVisible();

  await student.goto(researchUrl(topicPath));
  await expect(student.getByRole("link", { name: title, exact: true })).toBeVisible();
  await student.goto(researchUrl("/tasks"));
  const list = student.getByRole("region", { name: "任务列表", exact: true });
  await expect(list.getByRole("link", { name: title, exact: true })).toBeVisible();
  await selectOption(student, list, "课题", "独立任务");
  await expect(list.getByRole("link", { name: title, exact: true })).toHaveCount(0);
  await selectOption(student, list, "课题", topicTitle);
  await expect(list.getByRole("link", { name: title, exact: true })).toBeVisible();

  const transfer = advisor.getByRole("button", { name: "转派任务", exact: true });
  const transferDialog = advisor.getByRole("dialog", { name: "转派任务", exact: true });
  await transfer.click();
  await selectOption(advisor, transferDialog, undefined, successorName);
  const rejected = responseFor(advisor, `/api${taskPath}/reassign`, "POST");
  await transferDialog.getByRole("button", { name: "转派任务", exact: true }).click();
  const rejection = await rejected;
  expect(rejection.status()).toBe(409);
  const rejectionBody = await rejection.json();
  expect(rejectionBody.code).toBe("TASK_TOPIC_DETACH_REQUIRED");
  expect(rejectionBody.message).toMatch(/解除.*课题/);
  await expect(advisor.getByText(rejectionBody.message, { exact: true })).toBeVisible();
  await expect(transferDialog).toBeHidden();

  await manageTopic.click();
  await selectOption(advisor, change, "课题", "独立任务");
  const unlinked = responseFor(advisor, `/api${taskPath}/topic`, "POST");
  await change.getByRole("button", { name: "保存", exact: true }).click();
  const unlinkedResponse = await unlinked;
  expect(unlinkedResponse.status()).toBe(200);
  const unlinkedDetail = await unlinkedResponse.json();
  expect(unlinkedDetail.task).toMatchObject({ id: created.id, topicId: null });
  expect(unlinkedDetail.topicPeriods[0].endedAt).toEqual(expect.any(String));
  await expect(history.getByRole("link", { name: topicTitle, exact: true })).toBeVisible();
  await student.reload();
  await expect(list.getByRole("link", { name: title, exact: true })).toBeVisible();
  await selectOption(student, list, "课题", "独立任务");
  await expect(list.getByRole("link", { name: title, exact: true })).toBeVisible();

  await transfer.click();
  await selectOption(advisor, transferDialog, undefined, successorName);
  const transferred = responseFor(advisor, `/api${taskPath}/reassign`, "POST");
  await transferDialog.getByRole("button", { name: "转派任务", exact: true }).click();
  expect((await transferred).status()).toBe(200);
  const oldTask = responseFor(student, `/api${taskPath}`);
  await student.goto(researchUrl(taskPath));
  expect((await oldTask).status()).toBe(404);
  await expect(student.getByRole("alert")).toBeVisible();
  await successor.goto(researchUrl(taskPath));
  await expect(successor.getByRole("heading", { name: title, exact: true })).toBeVisible();
  await expect(successor.getByRole("region", { name: "课题归属历史", exact: true })).toHaveCount(0);
  const oldTopic = responseFor(successor, `/api${topicPath}`);
  await successor.goto(researchUrl(topicPath));
  expect((await oldTopic).status()).toBe(404);

  await advisor.goto(researchUrl(topicPath));
  await advisor.getByRole("button", { name: "交办任务", exact: true }).click();
  const context = advisor.getByRole("dialog", { name: "交办任务", exact: true });
  const contextTitle = "R05 浏览器从课题详情交办";
  const bound = await saveTask(advisor, context, contextTitle);
  expect(bound).toMatchObject({ assignee: { id: studentId }, topicId: topic.id });
  await advisor.goto(researchUrl(topicPath));
  await expect(advisor.getByRole("link", { name: contextTitle, exact: true }))
    .toHaveAttribute("href", `/tasks/${bound.id}`);

  const profilePath = `/people/${studentId}`;
  await advisor.goto(researchUrl(profilePath));
  const mainTitle = "R05 浏览器档案生效的主课题";
  await advisor.getByRole("textbox", { name: "新题目", exact: true }).fill(mainTitle);
  const thesis = responseFor(advisor, `/api${profilePath}/thesis-title`, "PUT");
  await advisor.getByRole("button", { name: "直接保存题目", exact: true }).click();
  expect((await thesis).status()).toBe(200);
  const mainLink = advisor.getByRole("link", { name: "查看主课题", exact: true });
  await expect(mainLink).toBeVisible();
  const mainTopicPath = await mainLink.getAttribute("href");
  expect(mainTopicPath).toMatch(/^\/topics\/[\w-]+$/);
  await advisor.reload();
  await expect(mainLink).toBeVisible();
  await advisor.getByRole("button", { name: "交办任务", exact: true }).click();
  const profile = advisor.getByRole("dialog", { name: "交办任务", exact: true });
  const fromProfile = await saveTask(advisor, profile, "R05 浏览器从档案主课题交办");
  expect(fromProfile).toMatchObject({ assignee: { id: studentId }, topicId: mainTopicPath?.split("/").at(-1) });

  await advisor.goto(researchUrl(profilePath));
  await expect(mainLink).toBeVisible();
  await advisor.getByRole("button", { name: "交办任务", exact: true }).click();
  await selectOption(advisor, profile, "课题", "独立任务");
  expect(await saveTask(advisor, profile, "R05 浏览器从档案独立交办")).toMatchObject({
    assignee: { id: studentId }, topicId: null,
  });
});

test("两位导师同时调整课题时，陈旧弹窗清除选择并刷新归属", async ({ researchPage }) => {
  const { concurrentEdit: { task, version, previous, replacement } } = researchData<Fixture>();
  const advisor = await researchPage("advisor");
  const peer = await researchPage("peer");
  const adjustment = "调整课题归属";
  const detailPath = `/api${task}`;
  const topicPath = `${detailPath}/topic`;
  const firstDialog = advisor.getByRole("dialog", { name: adjustment, exact: true });
  const secondDialog = peer.getByRole("dialog", { name: adjustment, exact: true });
  const firstAction = advisor.getByRole("button", { name: adjustment, exact: true });

  await Promise.all([advisor.goto(researchUrl(task)), peer.goto(researchUrl(task))]);
  const firstHistory = advisor.getByRole("region", { name: "课题归属历史", exact: true });
  await expect(firstHistory.getByRole("link", { name: previous.title, exact: true }))
    .toHaveAttribute("href", `/topics/${previous.id}`);
  await firstAction.click();
  await selectOption(advisor, firstDialog, "课题", "独立任务");
  await peer.getByRole("button", { name: adjustment, exact: true }).click();
  await selectOption(peer, secondDialog, "课题", replacement.title);
  const firstSave = responseFor(peer, topicPath, "POST");
  await secondDialog.getByRole("button", { name: "保存", exact: true }).click();
  const accepted = await firstSave;
  expect(accepted.status()).toBe(200);
  expect(accepted.request().postDataJSON()).toEqual({ version, topicId: replacement.id });
  const current = await accepted.json();
  expect(current.task).toMatchObject({ version: version + 1, topicId: replacement.id });

  const staleSave = responseFor(advisor, topicPath, "POST");
  const refresh = responseFor(advisor, detailPath);
  await firstDialog.getByRole("button", { name: "保存", exact: true }).click();
  const rejected = await staleSave;
  expect(rejected.status()).toBe(409);
  expect((await rejected.json()).code).toBe("STALE_VERSION");
  expect(rejected.request().postDataJSON()).toEqual({ version, topicId: null });
  const refreshed = await refresh;
  expect(refreshed.status()).toBe(200);
  expect(await refreshed.json()).toEqual(current);
  await expect(firstDialog).toBeHidden();
  await expect(firstHistory.getByRole("link", { name: replacement.title, exact: true }))
    .toHaveAttribute("href", `/topics/${replacement.id}`);

  await firstAction.click();
  const reviewed = responseFor(advisor, topicPath, "POST");
  await firstDialog.getByRole("button", { name: "保存", exact: true }).click();
  const unchanged = await reviewed;
  expect(unchanged.status()).toBe(200);
  expect(unchanged.request().postDataJSON()).toEqual({ version: version + 1, topicId: replacement.id });
  expect(await unchanged.json()).toEqual(current);
});

test("重访任务、课题与文件旧链接时按当前身份裁剪", async ({ researchPage }) => {
  const { transferred } = researchData<Fixture>();
  const advisor = await researchPage("advisor");
  const successor = await researchPage("other");
  const outsider = await researchPage("browser_student");

  await advisor.goto(researchUrl(transferred.task));
  await expect(advisor.getByRole("region", { name: "课题归属历史", exact: true })
    .getByRole("link", { name: transferred.topicTitle, exact: true })).toBeVisible();
  await successor.goto(researchUrl(transferred.task));
  await expect(successor.getByRole("heading", { name: transferred.title, exact: true })).toBeVisible();
  await expect(successor.getByText(transferred.topicTitle, { exact: true })).toHaveCount(0);
  await expect(successor.getByRole("link", { name: transferred.fileName, exact: true }))
    .toHaveAttribute("href", transferred.file);
  expect((await successor.request.get(researchUrl(transferred.file))).status()).toBe(200);
  expect((await successor.request.get(researchUrl(`/api${transferred.topic}`))).status()).toBe(404);

  const denied = responseFor(outsider, `/api${transferred.task}`);
  await outsider.goto(researchUrl(transferred.task));
  expect((await denied).status()).toBe(404);
  await expect(outsider.getByRole("alert")).toBeVisible();
  await expect(outsider.getByText(transferred.title, { exact: true })).toHaveCount(0);
  expect((await outsider.request.get(researchUrl(transferred.file))).status()).toBe(404);
});
