import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { devices, expect, type Browser, type BrowserContext, type Page } from "@playwright/test";
import { researchData, researchUrl, test } from "./fixtures";

type Person = { id: string; name: string };
type Titled = { id: string; title: string };
type Meeting = Titled & { date: string };
type FileLink = { url: string; filename: string; sha256: string };
type TaskMaterial = Titled & { logId: string; currentLog: string; files: FileLink[] };
type Fixture = {
  student: Person;
  other: Person;
  main: Titled;
  declined: Titled;
  privateTaskId: string;
  privateTaskTitle: string;
  plan: string;
  progress: string;
  feedback: string;
  journalBody: string;
  journalComment: string;
  reportBody: string;
  privateNote: string;
  journalDay: string;
  week: string;
  report: { meetingId: string; presentationId: string; date: string };
  oldDue: string;
  newDue: string;
  meetings: Meeting[];
  collaboration: { topic: Titled; historical: TaskMaterial & { oldLog: string }; ongoing: TaskMaterial };
  boardIndex: number;
};

const nav = (page: Page) => page.getByRole("navigation", { name: "主导航", exact: true });
const breadcrumbs = (page: Page) => page.getByRole("navigation", { name: "面包屑导航", exact: true });
const profilePath = ({ id }: Person) => `/people/${id}`;
const reportPath = (data: Fixture) => `/reports/${data.student.id}/${data.week}`;
const presentationPath = (data: Fixture) => `/presentations/${data.report.presentationId}`;
const journalPath = (data: Fixture) => `/journals?${new URLSearchParams({ studentId: data.student.id, date: data.journalDay })}`;
const taskPath = (id: string) => `/tasks/${id}`;
const studentRow = (page: Page, student: Person) =>
  page.getByRole("row").filter({ has: page.locator(`a[href="${profilePath(student)}"]`) });

function responseFor(page: Page, path: string, method = "GET") {
  return page.waitForResponse((response) =>
    new URL(response.url()).pathname === path && response.request().method() === method);
}

async function openNav(page: Page, name: string, path: string) {
  const item = nav(page).getByRole("button", { name, exact: true });
  if (await page.evaluate(() => navigator.maxTouchPoints > 0)) await item.tap();
  else await item.click();
  await expect(page).toHaveURL((url) => url.pathname === path);
}

async function advisorProfile(advisor: Page, data: Fixture) {
  const row = studentRow(advisor, data.student);
  await row.locator(`a[href="${profilePath(data.student)}"]`).click();
  await expect(advisor).toHaveURL(researchUrl(profilePath(data.student)));
  await expect(advisor.getByRole("heading", { name: data.student.name, exact: true })).toBeVisible();
  await expect(advisor.getByRole("region", { name: "科研档案", exact: true })).toBeVisible();
}

async function goToFilteredStudent(advisor: Page, data: Fixture) {
  await advisor.goto(researchUrl("/"));
  await expect(advisor).toHaveURL(researchUrl("/students"));
  await openNav(advisor, "科研工作台", "/research");
  await expect(breadcrumbs(advisor)).toContainText("科研工作台");
  await expect(advisor.getByRole("columnheader", { name: /评分|分数|排名/ })).toHaveCount(0);
  await advisor.goto(researchUrl("/research?limit=1"));
  const name = advisor.getByRole("textbox", { name: "按姓名筛选" });
  await name.fill("学生");
  await expect(advisor).toHaveURL((url) => url.searchParams.get("name") === "学生");
  const pagination = advisor.getByRole("navigation", { name: "分页" });
  for (let index = 0; index < data.boardIndex; index += 1) {
    await pagination.getByRole("button", { name: "下一页", exact: true }).click();
    await expect(advisor).toHaveURL((url) => url.searchParams.get("offset") === String(index + 1));
  }
  await studentRow(advisor, data.student).getByRole("button", { name: `展开 ${data.student.name}`, exact: true }).click();
  await expect(advisor).toHaveURL((url) => url.searchParams.get("studentId") === data.student.id);
  await expect(advisor.getByRole("link", { name: "加入组会议程", exact: true }))
    .toHaveAttribute("href", `/meetings?agendaStudentId=${data.student.id}`);
  await advisorProfile(advisor, data);
}

async function expectBoardPosition(advisor: Page, data: Fixture) {
  await expect(advisor).toHaveURL((url) => url.pathname === "/research"
    && url.searchParams.get("name") === "学生" && url.searchParams.get("limit") === "1"
    && Number(url.searchParams.get("offset")) === data.boardIndex
    && url.searchParams.get("studentId") === data.student.id && url.searchParams.get("position") === data.student.id);
  await expect(advisor.getByRole("textbox", { name: "按姓名筛选" })).toHaveValue("学生");
  const row = studentRow(advisor, data.student);
  await expect(row.getByRole("button", { name: `收起 ${data.student.name}`, exact: true })).toBeVisible();
  await expect(row.locator(`a[href="${profilePath(data.student)}"]`)).toBeInViewport();
}

async function assignFromProfile(advisor: Page, data: Fixture, title: string, deadline: string) {
  await expect(advisor.getByText(data.plan, { exact: true })).toBeVisible();
  const requests: string[] = [];
  const observe = (request: import("@playwright/test").Request) => {
    if (request.resourceType() === "document") requests.push(request.url());
  };
  advisor.on("request", observe);
  const agenda = advisor.getByRole("link", { name: "加入组会议程", exact: true });
  await agenda.click();
  await expect(advisor).toHaveURL(researchUrl(`/meetings?agendaStudentId=${data.student.id}`));
  await advisor.goBack();
  await expect(advisor).toHaveURL(researchUrl(profilePath(data.student)));
  const evidence = advisor.getByRole("link", { name: "周报留言", exact: true });
  await expect(evidence).toHaveAttribute("href", reportPath(data));
  await evidence.click();
  await expect(advisor).toHaveURL(researchUrl(reportPath(data)));
  await expect(advisor.getByText(data.feedback, { exact: true })).toBeVisible();
  await advisor.goBack();
  await expect(advisor).toHaveURL(researchUrl(profilePath(data.student)));
  advisor.off("request", observe);
  expect(requests).toEqual([]);

  await advisor.getByRole("button", { name: "交办任务", exact: true }).click();
  const dialog = advisor.getByRole("dialog", { name: "交办任务", exact: true });
  await dialog.getByRole("textbox", { name: "标题", exact: true }).fill(title);
  await dialog.getByRole("textbox", { name: "预期成果", exact: true }).fill("交付同批样本的对照表");
  await expect(dialog.getByRole("combobox", { name: "课题", exact: true })).toBeEnabled();
  const due = dialog.getByRole("combobox", { name: "截止日期", exact: true });
  await due.fill(deadline);
  await due.press("Tab");
  const saved = responseFor(advisor, "/api/tasks", "POST");
  await dialog.getByRole("button", { name: "创建任务", exact: true }).click();
  const result = await saved;
  expect(result.status()).toBe(201);
  const { task } = await result.json();
  expect(task).toMatchObject({
    title, dueDate: deadline, assignee: { id: data.student.id }, confirmation: "confirmed", topicId: data.main.id,
  });
  await expect(advisor).toHaveURL(researchUrl(taskPath(task.id)));
  await expect(dialog).toBeHidden();
  await advisor.goBack();
  await expect(advisor).toHaveURL(researchUrl(profilePath(data.student)));
  return task.id as string;
}

async function enterMyResearch(student: Page, member: Person) {
  const source = responseFor(student, `/api${profilePath(member)}/research`);
  await openNav(student, "我的科研", "/my-research");
  expect((await source).status()).toBe(200);
  await expect(breadcrumbs(student)).toContainText("我的科研");
}

async function receiveAssignment(student: Page, data: Fixture, taskId: string, title: string, deadline: string) {
  await student.goto(researchUrl("/"));
  await expect(student).toHaveURL(researchUrl("/students"));
  await enterMyResearch(student, data.student);
  await expect(student.getByText(data.plan, { exact: true })).toBeVisible();
  await expect(student.getByRole("link", { name: "周报留言", exact: true })).toHaveAttribute("href", reportPath(data));
  await expect(student.getByText(data.privateNote, { exact: true })).toHaveCount(0);
  await expect(student.getByText(/组内评分|\/ 5 分/)).toHaveCount(0);
  const declinedName = { name: data.declined.title, exact: true };
  const declined = student.getByRole("region", { name: "上次决定", exact: true }).getByRole("link", declinedName);
  await expect(declined).toHaveAttribute("href", taskPath(data.declined.id));
  await expect(declined.locator("..").getByText("未采纳", { exact: true })).toBeVisible();
  await expect(declined.locator("..").getByText("进行中", { exact: true })).toHaveCount(0);
  await expect(student.getByRole("region", { name: "到期任务", exact: true }).getByRole("link", declinedName)).toHaveCount(0);
  for (const [name, path] of [
    ["写实验日志", "/journals"],
    ["填写周报", reportPath(data)],
  ]) {
    const shortcut = student.getByRole("link", { name, exact: true });
    await expect(shortcut).toHaveAttribute("href", path);
    await shortcut.click();
    await expect(student).toHaveURL(researchUrl(path));
    if (name === "请求导师帮助") {
      await expect(student.getByRole("dialog", { name, exact: true })).toBeVisible();
    }
    await student.goBack();
    await expect(student).toHaveURL(researchUrl("/my-research"));
  }
  const assignment = student.getByRole("region", { name: "到期任务", exact: true })
    .getByRole("link", { name: title, exact: true });
  await expect(assignment).toHaveAttribute("href", taskPath(taskId));
  await assignment.click();
  await expect(student).toHaveURL(researchUrl(taskPath(taskId)));
  await expect(student.getByRole("heading", { name: title, exact: true })).toBeVisible();
  await expect(student.getByText("交付同批样本的对照表", { exact: true })).toBeVisible();
  await expect(student.getByText(deadline, { exact: true }).first()).toBeVisible();
  const started = responseFor(student, `/api${taskPath(taskId)}/status`, "POST");
  await student.getByRole("button", { name: "开始任务", exact: true }).click();
  const response = await started;
  expect(response.status()).toBe(200);
  expect(await response.json()).toMatchObject({ task: { id: taskId, status: "in_progress" } });
}

async function recordSameTask(advisor: Page, data: Fixture, taskId: string, title: string) {
  const last = advisor.getByRole("region", { name: "上次决定", exact: true });
  await expect(last.getByText(`当时截止 ${data.oldDue}`, { exact: true })).toBeVisible();
  await expect(last.getByText(`当前截止 ${data.newDue}`, { exact: true })).toBeVisible();
  const oldPresentation = last.locator(`a[href="${presentationPath(data)}"]`).first();
  await oldPresentation.click();
  await expect(advisor).toHaveURL((url) => url.pathname === presentationPath(data));
  await expect(advisor.getByText("5 / 5 分", { exact: true })).toBeVisible();
  const decisions = advisor.getByRole("region", { name: "组会决定", exact: true });
  const earlier = decisions.getByText(`原截止日 ${data.oldDue}`, { exact: true }).locator("../..").filter({
    has: advisor.getByRole("link", { name: data.privateTaskTitle, exact: true }),
  });
  await expect(earlier.getByRole("link", { name: data.privateTaskTitle, exact: true })).toBeVisible();
  await expect(earlier.getByText(`当前截止日 ${data.newDue}`, { exact: true })).toBeVisible();
  await decisions.getByRole("button", { name: "记录决定", exact: true }).click();
  const dialog = advisor.getByRole("dialog", { name: "记录决定", exact: true });
  await dialog.getByRole("combobox", { name: "已有任务", exact: true }).click();
  await advisor.getByRole("option", { name: title, exact: true }).click();
  await dialog.getByRole("combobox", { name: "决定", exact: true }).click();
  await advisor.getByRole("option", { name: "关联任务", exact: true }).click();
  const linked = responseFor(advisor, `/api${presentationPath(data)}/decisions`, "POST");
  await dialog.getByRole("button", { name: "保存决定", exact: true }).click();
  const response = await linked;
  expect(response.status()).toBe(201);
  expect(await response.json()).toMatchObject({ taskId, decision: "link", current: { status: "in_progress" } });
  await expect(decisions.getByRole("link", { name: title, exact: true })).toHaveAttribute("href", taskPath(taskId));
  await advisor.goBack();
  await expect(advisor).toHaveURL(researchUrl(profilePath(data.student)));
}

async function addToAgendaAndReview(advisor: Page, data: Fixture, meeting: Meeting, taskId: string, title: string) {
  await advisor.getByRole("link", { name: "加入组会议程", exact: true }).click();
  await expect(advisor).toHaveURL((url) => url.pathname === "/meetings"
    && url.searchParams.get("agendaStudentId") === data.student.id);
  const choice = advisor.getByRole("link", { name: meeting.title, exact: true });
  await expect(choice).toHaveAttribute("href", `/meetings/${meeting.id}?agendaStudentId=${data.student.id}`);
  await choice.click();
  const dialog = advisor.getByRole("dialog", { name: "安排学生汇报", exact: true });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole("combobox").first()).toContainText(data.student.name);
  const adding = responseFor(advisor, `/api/meetings/${meeting.id}/presentations`, "POST");
  await dialog.getByRole("button", { name: "添加至议程", exact: true }).click();
  const response = await adding;
  expect(response.status()).toBe(201);
  const { presentations } = await response.json();
  expect(presentations).toMatchObject([{ presenterId: data.student.id, kind: "work" }]);
  await advisor.getByRole("button", { name: "会前回顾", exact: true }).click();
  await expect(advisor).toHaveURL((url) => url.pathname === `/presentations/${presentations[0].id}`);
  const recap = advisor.getByRole("region", { name: "会前回顾", exact: true });
  await expect(recap.getByRole("link", { name: "上次有效工作汇报", exact: true })).toHaveAttribute("href", presentationPath(data));
  const lastDecision = recap.getByRole("region", { name: "上次决定", exact: true })
    .getByRole("link", { name: title, exact: true });
  await expect(lastDecision).toHaveAttribute("href", taskPath(taskId));
  await expect(lastDecision.locator("../..")).toContainText("进行中");
}

async function impersonate(admin: Page, member: Person) {
  await openNav(admin, "用户管理", "/people");
  const account = studentRow(admin, member).getByRole("button", { name: "账号管理" });
  if (await admin.evaluate(() => navigator.maxTouchPoints > 0)) await account.tap();
  else await account.hover();
  const entry = admin.getByRole("menuitem", { name: "切换至此身份" });
  await entry.click();
  await expect(admin.getByRole("button", { name: "退出切换", exact: true })).toBeVisible();
  await expect(admin.getByRole("button", { name: member.name, exact: true })).toBeVisible();
}

async function expectPrivateSourcesDenied(reader: Page, data: Fixture, newTaskId: string, title: string) {
  const denied = await reader.request.get(researchUrl(`/api${profilePath(data.student)}/research`));
  expect(denied.status()).toBe(403);
  expect(await denied.json()).toMatchObject({ code: "FORBIDDEN" });
  await reader.goto(researchUrl(profilePath(data.student)));
  await expect(reader.getByRole("heading", { name: data.student.name, exact: true })).toBeVisible();
  await expect(reader.getByText("工作动态", { exact: true })).toBeVisible();
  await expect(reader.getByRole("region", { name: "科研档案", exact: true })).toHaveCount(0);
  for (const privateText of [data.privateTaskTitle, data.plan, data.progress, data.feedback, title]) {
    await expect(reader.getByText(privateText, { exact: true })).toHaveCount(0);
  }
  for (const source of [
    { route: taskPath(newTaskId), api: `/api${taskPath(newTaskId)}`, privateText: title },
    { route: journalPath(data), api: `/api/journals/${data.student.id}/${data.journalDay}`, privateText: data.journalBody },
    { route: reportPath(data), api: `/api${reportPath(data)}`, privateText: data.reportBody },
  ]) {
    const result = responseFor(reader, source.api);
    await reader.goto(researchUrl(source.route));
    const response = await result;
    expect(response.status()).toBe(404);
    expect(await response.json()).toMatchObject({ code: "NOT_FOUND" });
    await expect(reader.getByText(source.privateText, { exact: true })).toHaveCount(0);
    await expect(reader.getByRole("alert")).toBeVisible();
  }
}

async function readIdentity(page: Page) {
  const response = await page.request.get(researchUrl("/api/session"));
  expect(response.status()).toBe(200);
  return await response.json() as {
    real: { accountId: string; roles: string[] };
    effective: { accountId: string; personId: string };
  };
}

async function restoreAdmin(admin: Page, accountId: string) {
  await admin.getByRole("button", { name: "退出切换", exact: true }).click();
  await expect(admin).toHaveURL(researchUrl("/students"));
  expect((await readIdentity(admin)).effective.accountId).toBe(accountId);
}

async function switchAndCheck(admin: Page, data: Fixture, newTaskId: string, title: string) {
  await admin.goto(researchUrl("/students"));
  const original = await readIdentity(admin);
  expect(original.real.roles).toContain("admin");
  expect(original.effective.accountId).toBe(original.real.accountId);
  try {
    await impersonate(admin, data.student);
    expect((await readIdentity(admin)).effective.personId).toBe(data.student.id);
    await enterMyResearch(admin, data.student);
    await expect(admin.getByRole("region", { name: "到期任务", exact: true }).getByRole("link", { name: title, exact: true }))
      .toHaveAttribute("href", taskPath(newTaskId));
    await expect(admin.getByText(data.plan, { exact: true })).toBeVisible();
    await restoreAdmin(admin, original.real.accountId);

    await impersonate(admin, data.other);
    expect((await readIdentity(admin)).effective.personId).toBe(data.other.id);
    await enterMyResearch(admin, data.other);
    const topic = data.collaboration.topic;
    await expect(admin.getByRole("link", { name: topic.title, exact: true })).toHaveAttribute("href", `/topics/${topic.id}`);
    for (const stale of [data.privateTaskTitle, title, data.plan, data.progress, data.feedback]) {
      await expect(admin.getByText(stale, { exact: true })).toHaveCount(0);
    }
    await expectPrivateSourcesDenied(admin, data, newTaskId, title);
    await restoreAdmin(admin, original.real.accountId);
  } finally {
    // The fixture's account cookie is reused across browser scenarios.
    if (!admin.isClosed() && (await readIdentity(admin)).effective.accountId !== original.real.accountId) {
      const url = researchUrl("/api/session/impersonation");
      const restored = await admin.request.delete(url, { headers: { Origin: new URL(url).origin } });
      expect(restored.status()).toBe(200);
      expect((await readIdentity(admin)).effective.accountId).toBe(original.real.accountId);
    }
  }
}

async function atViewport(
  browser: Browser, original: Page, width: "桌面" | "窄屏", contexts: BrowserContext[],
) {
  if (width === "桌面") return original;
  const context = await browser.newContext({
    ...devices["Pixel 7"],
    viewport: { width: 390, height: 844 },
    storageState: await original.context().storageState(),
  });
  contexts.push(context);
  return context.newPage();
}

test("组会列表先于学生名册加载时，选择会议仍预选科研档案中的学生", async ({ researchPage }) => {
  const data = researchData<Fixture>();
  const advisor = await researchPage("advisor");
  const meeting = data.meetings[0];
  let unblockRoster = () => {};
  let markRosterRequested = () => {};
  const rosterHeld = new Promise<void>((resolve) => { unblockRoster = resolve; });
  const rosterRequested = new Promise<void>((resolve) => { markRosterRequested = resolve; });
  const matchRoster = (url: URL) => url.pathname === "/api/people" && url.searchParams.get("kind") === "student";
  await advisor.route(matchRoster, async (route) => {
    markRosterRequested();
    await rosterHeld;
    await route.continue();
  });
  try {
    // The profile and meeting list can now share an in-flight directory request.
    await advisor.goto(researchUrl(profilePath(data.student)));
    await expect(advisor.getByRole("heading", { name: data.student.name, exact: true })).toBeVisible();
    const meetings = responseFor(advisor, "/api/meetings");
    await advisor.getByRole("link", { name: "加入组会议程", exact: true }).click();
    await rosterRequested;
    expect((await meetings).status()).toBe(200);
    const choice = advisor.getByRole("link", { name: meeting.title, exact: true });
    await expect(choice).toHaveAttribute("href", `/meetings/${meeting.id}?agendaStudentId=${data.student.id}`);
    await choice.click();
    await expect(advisor).toHaveURL((url) => url.pathname === `/meetings/${meeting.id}`
      && url.searchParams.get("agendaStudentId") === data.student.id);
  } finally {
    unblockRoster();
  }
  const dialog = advisor.getByRole("dialog", { name: "安排学生汇报", exact: true });
  await expect(dialog.getByRole("combobox").first()).toContainText(data.student.name);
});

for (const [index, width] of (["桌面", "窄屏"] as const).entries()) {
  test(`${width}从科研工作台筛选、交办、学生查收并回到组会核对同一任务`, async ({ browser, researchPage }) => {
    test.setTimeout(120_000);
    const data = researchData<Fixture>();
    const meeting = data.meetings[index];
    const title = `R19 ${width}从科研档案发出的交办`;
    const contexts: BrowserContext[] = [];
    try {
      const [advisor, student, admin] = await Promise.all(["advisor", "student", "admin"].map(async (actor) =>
        atViewport(browser, await researchPage(actor), width, contexts)));
      const pageErrors: string[] = [];
      for (const page of [advisor, student, admin]) {
        page.setDefaultTimeout(12_000);
        page.on("pageerror", (error) => pageErrors.push(error.message));
      }
      await goToFilteredStudent(advisor, data);
      const taskId = await assignFromProfile(advisor, data, title, meeting.date);
      await advisor.goBack();
      await expectBoardPosition(advisor, data);
      await receiveAssignment(student, data, taskId, title, meeting.date);
      await advisorProfile(advisor, data);
      await recordSameTask(advisor, data, taskId, title);
      await addToAgendaAndReview(advisor, data, meeting, taskId, title);
      await switchAndCheck(admin, data, taskId, title);
      expect(pageErrors).toEqual([]);
    } finally {
      await Promise.all(contexts.map((context) => context.close()));
    }
  });
}

async function downloadFromTask(page: Page, file: FileLink) {
  const link = page.getByRole("link", { name: file.filename, exact: true });
  await expect(link).toHaveAttribute("href", file.url);
  const [download] = await Promise.all([page.waitForEvent("download"), link.click()]);
  expect(download.suggestedFilename()).toBe(file.filename);
  expect(createHash("sha256").update(await readFile(await download.path())).digest("hex")).toBe(file.sha256);
}

test("无任务学生从我的科研进入协作课题，查看加入前后的任务、日志版本与师生附件", async ({ researchPage }) => {
  test.setTimeout(75_000);
  const data = researchData<Fixture>();
  const reader = await researchPage("other");
  await reader.goto(researchUrl("/students"));
  await enterMyResearch(reader, data.other);
  const { topic, historical, ongoing } = data.collaboration;
  const collaboration = reader.getByRole("region", { name: "协作课题", exact: true })
    .getByRole("link", { name: topic.title, exact: true });
  await expect(reader.getByRole("region", { name: "到期任务", exact: true })).toContainText("暂无未结任务");
  await expect(collaboration).toHaveAttribute("href", `/topics/${topic.id}`);
  for (const title of [historical.title, ongoing.title, data.plan, data.progress, data.feedback]) {
    await expect(reader.getByText(title, { exact: true })).toHaveCount(0);
  }
  await collaboration.click();
  await expect(reader).toHaveURL(researchUrl(`/topics/${topic.id}`));
  for (const item of [historical, ongoing]) {
    await reader.getByRole("link", { name: item.title, exact: true }).click();
    await expect(reader).toHaveURL(researchUrl(taskPath(item.id)));
    await expect(reader.locator(`#log-${item.logId}`).getByText(item.currentLog, { exact: true })).toBeVisible();
    await expect(reader.getByRole("button", { name: /^(开始任务|编辑任务|编辑日志|新增日志|上传学生附件)$/ })).toHaveCount(0);
    if ("oldLog" in item) {
      await reader.getByRole("button", { name: "历史版本", exact: true }).click();
      const history = reader.getByRole("dialog", { name: "日志历史版本", exact: true });
      await history.getByRole("combobox").click();
      await reader.getByRole("option", { name: /^v1 · / }).click();
      await expect(history.getByText(historical.oldLog, { exact: true })).toBeVisible();
      await expect(history.getByRole("button", { name: "删除此版本", exact: true })).toHaveCount(0);
      await history.getByText("关闭", { exact: true }).click();
    }
    for (const file of item.files) await downloadFromTask(reader, file);
    await expect(reader.locator(`a[href="${journalPath(data)}"]`)).toHaveCount(0);
    await expect(reader.getByText(data.journalComment, { exact: true })).toHaveCount(0);
    await reader.goBack();
    await expect(reader).toHaveURL(researchUrl(`/topics/${topic.id}`));
  }
});

test("匿名和纯管理员或导师打开我的科研时沿用相应的入口限制", async ({ page, researchPage }) => {
  await page.goto(researchUrl("/my-research"));
  await expect(page).toHaveURL(researchUrl("/login"));
  for (const actor of ["admin", "advisor"]) {
    const browserPage = await researchPage(actor);
    const identity = await readIdentity(browserPage);
    expect(identity.effective.accountId).toBe(identity.real.accountId);
    await browserPage.goto(researchUrl("/my-research"));
    await expect(browserPage).toHaveURL(researchUrl("/my-research"));
    await expect(browserPage.getByRole("alert")).toContainText("仅在组学生可使用我的科研");
    await expect(nav(browserPage).getByRole("button", { name: "我的科研", exact: true })).toHaveCount(0);
    await expect(browserPage.getByRole("heading", { name: "我的科研", exact: true })).toHaveCount(0);
  }
});

test("档案可为无任务协作者交办在研共享课题，任务列表换人时清除原选择", async ({ researchPage }) => {
  const { collaboratorAssignment: data } = researchData<{
    collaboratorAssignment: {
      student: Person;
      nonmember: Person;
      main: string;
      owned: string;
      paused: string;
      shared: Titled;
      successorTopic: string;
    };
  }>();
  const advisor = await researchPage("advisor");
  const student = await researchPage("browser_reader");
  const sharedTitle = "R19 从档案交办给协作者的任务";

  await advisor.goto(researchUrl(profilePath(data.student)));
  await expect(advisor.getByRole("region", { name: "协作课题", exact: true })
    .getByRole("link", { name: data.shared.title, exact: true })).toHaveAttribute("href", `/topics/${data.shared.id}`);
  await expect(advisor.getByRole("region", { name: "到期任务", exact: true })).toContainText("暂无未结任务");
  await advisor.getByRole("button", { name: "交办任务", exact: true }).click();
  const dialog = advisor.getByRole("dialog", { name: "交办任务", exact: true });
  const topic = dialog.getByRole("combobox", { name: "课题", exact: true });
  const shared = advisor.getByRole("option", { name: data.shared.title, exact: true });
  await expect(topic).toHaveValue(data.main);
  await topic.click();
  await expect(advisor.getByRole("option", { name: "独立任务", exact: true })).toBeVisible();
  await expect(advisor.getByRole("option", { name: data.owned, exact: true })).toBeVisible();
  await expect(advisor.getByRole("option", { name: data.paused, exact: true })).toHaveCount(0);
  await expect(shared).toBeVisible();
  await shared.click();
  await dialog.getByRole("textbox", { name: "标题", exact: true }).fill(sharedTitle);
  const posted = responseFor(advisor, "/api/tasks", "POST");
  await dialog.getByRole("button", { name: "创建任务", exact: true }).click();
  const response = await posted;
  expect(response.status()).toBe(201);
  const { task } = await response.json();
  expect(task).toMatchObject({
    title: sharedTitle, assignee: { id: data.student.id }, topicId: data.shared.id, confirmation: "confirmed",
  });

  await student.goto(researchUrl("/students"));
  await enterMyResearch(student, data.student);
  const received = student.getByRole("region", { name: "到期任务", exact: true })
    .getByRole("link", { name: sharedTitle, exact: true });
  await expect(received).toHaveAttribute("href", taskPath(task.id));
  await received.click();
  await expect(student.getByRole("heading", { name: sharedTitle, exact: true })).toBeVisible();
  await expect(student.locator("dl").getByRole("link", { name: data.shared.title, exact: true }))
    .toHaveAttribute("href", `/topics/${data.shared.id}`);

  await advisor.goto(researchUrl("/tasks"));
  await advisor.getByRole("button", { name: "交办任务", exact: true }).click();
  const assignee = dialog.getByRole("combobox", { name: "执行人", exact: true });
  await assignee.click();
  await advisor.getByRole("option", { name: data.student.name, exact: true }).click();
  await topic.click();
  await shared.click();
  await expect(topic).toHaveValue(data.shared.title);

  await assignee.click();
  await advisor.getByRole("option", { name: data.nonmember.name, exact: true }).click();
  await expect(topic).toHaveValue("独立任务");
  await topic.click();
  await expect(advisor.getByRole("option", { name: data.successorTopic, exact: true })).toBeVisible();
  for (const title of [data.shared.title, data.main, data.owned, data.paused]) {
    await expect(advisor.getByRole("option", { name: title, exact: true })).toHaveCount(0);
  }
  await advisor.keyboard.press("Escape");
  await dialog.getByRole("textbox", { name: "标题", exact: true }).fill("R19 换执行人后保存的独立任务");
  const nextPost = responseFor(advisor, "/api/tasks", "POST");
  await dialog.getByRole("button", { name: "创建任务", exact: true }).click();
  const next = await nextPost;
  expect(next.status()).toBe(201);
  expect((await next.json()).task).toMatchObject({ topicId: null, assignee: { id: data.nonmember.id } });
});

test("筛选仅更新科研历史并取消旧请求，失权时移除概览", async ({ researchPage }) => {
  const data = researchData<Fixture>();
  const student = await researchPage("student");
  const endpoint = researchUrl(`/api/people/${data.student.id}/research`);
  const history = student.getByRole("region", { name: "科研档案", exact: true });
  const overview = student.getByRole("region", { name: "科研概览", exact: true });
  const kind = history.getByRole("combobox", { name: "记录类型" });
  const filter = history.getByRole("button", { name: "筛选", exact: true });
  let release: () => void = () => {};
  const hold = new Promise<void>((resolve) => { release = resolve; });
  let overviewReads = 0;
  const revokedTopic = data.main.id;
  await student.route((url) => url.origin + url.pathname === endpoint, async (route) => {
    const params = new URL(route.request().url()).searchParams;
    if (params.get("view") === "overview" && ++overviewReads > 1) {
      const response = await route.fetch();
      const body = await response.json();
      body.overview.topics = body.overview.topics.filter((topic: { id: string }) => topic.id !== revokedTopic);
      await route.fulfill({ response, json: body });
    } else if (params.get("topicId") === revokedTopic) {
      await route.fulfill({ status: 404, json: { code: "NOT_FOUND", message: "记录不存在" } });
    } else {
      if (params.get("kind") === "task_event") await hold;
      await route.continue().catch(() => undefined);
    }
  });

  await student.goto(researchUrl("/my-research"));
  await expect(overview.getByText(data.plan, { exact: true })).toBeVisible();
  const first = student.waitForRequest((request) => request.url().includes("kind=task_event"));
  await kind.click();
  await student.getByRole("option", { name: "任务事件", exact: true }).click();
  await filter.click();
  await first;
  await expect(filter).toBeFocused();
  await expect(overview.getByText(data.plan, { exact: true })).toBeVisible();
  await expect(history.locator('[aria-busy="true"]')).toBeVisible();

  await kind.click();
  await student.getByRole("option", { name: "实验日志", exact: true }).click();
  await filter.click();
  await expect(student).toHaveURL((url) => url.searchParams.get("kind") === "journal");
  await expect(history.getByRole("link", { name: "查看当天日志" }).first()).toBeVisible();
  release();
  await expect(history.getByText("创建任务", { exact: true })).toHaveCount(0);
  await expect(filter).toBeFocused();
  await expect(overview.getByText(data.plan, { exact: true })).toBeVisible();
  expect(overviewReads).toBe(1);

  const topic = history.getByRole("combobox", { name: "课题", exact: true });
  await topic.click();
  await student.getByRole("option", { name: data.main.title, exact: true }).click();
  await filter.click();
  await expect(history.getByText("记录不存在", { exact: true })).toBeVisible();
  await expect(overview).toHaveCount(0);
  await expect(history.getByRole("link")).toHaveCount(0);

  await student.goBack();
  await expect(history.getByRole("link", { name: "查看当天日志" }).first()).toBeVisible();
  await expect(overview.getByText(data.plan, { exact: true })).toBeVisible();
  expect(overviewReads).toBe(2);
  await topic.click();
  await expect(student.getByRole("option", { name: data.main.title, exact: true })).toHaveCount(0);
  await expect(student.getByRole("option").first()).toBeVisible();
});

for (const status of [401, 403] as const) {
  test(`筛选收到 ${status} 时清除此前可读内容`, async ({ researchPage }) => {
    const data = researchData<Fixture>();
    const student = await researchPage("student");
    const history = student.getByRole("region", { name: "科研档案", exact: true });
    const overview = student.getByRole("region", { name: "科研概览", exact: true });
    await student.goto(researchUrl("/my-research"));
    await expect(overview.getByText(data.plan, { exact: true })).toBeVisible();
    await expect(history.getByRole("link").first()).toBeVisible();
    await student.route((url) => url.pathname === `/api/people/${data.student.id}/research`
      && url.searchParams.get("view") === "history", (route) => route.fulfill({
      status,
      json: status === 401 ? { code: "UNAUTHENTICATED", message: "请登录" } : { code: "FORBIDDEN", message: "无权执行此操作" },
    }));
    await history.getByRole("button", { name: "筛选", exact: true }).click();
    await expect(overview).toHaveCount(0);
    await expect(history.getByRole("link")).toHaveCount(0);
    if (status === 401) await expect(student).toHaveURL((url) => url.pathname === "/login");
    else await expect(history.getByText("无权执行此操作", { exact: true })).toBeVisible();
  });
}

test("工作台筛选选项加载失败后可原地重试，列表和搜索保留", async ({ researchPage }) => {
  const { student } = researchData<Fixture>();
  const advisor = await researchPage("advisor");
  await advisor.route("**/api/directions", (route) => route.abort("failed"), { times: 1 });
  await advisor.goto(researchUrl(`/research?name=${encodeURIComponent(student.name)}`));
  await expect(studentRow(advisor, student)).toBeVisible();
  const retry = advisor.getByRole("button", { name: "重试加载筛选项" });
  const response = responseFor(advisor, "/api/directions");
  await retry.click();
  expect((await response).status()).toBe(200);
  await expect(retry).toHaveCount(0);
  await expect(advisor.getByPlaceholder("按姓名筛选")).toHaveValue(student.name);
  await expect(studentRow(advisor, student)).toBeVisible();
});
