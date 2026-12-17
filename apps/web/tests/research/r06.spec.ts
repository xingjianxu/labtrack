import { expect, type Locator, type Page } from "@playwright/test";
import { researchData, researchUrl, test } from "./fixtures";

type Fixture = {
  studentId: string;
  taskId: string;
  taskTitle: string;
  weeks: [string, string, string];
  oldLink: { path: string; file: string; title: string };
  unavailable: { week: string; following: string; items: { id: string; goal: string }[] };
};

type WeekItem = {
  id: string;
  taskId: string | null;
  previousId: string | null;
  carryCount: number;
  weekStart: string;
};

const independentGoal = "R06 浏览器独立周目标";
const linkedGoal = "R06 浏览器阶段目标";
const newTaskGoal = "R06 浏览器同步建单目标";
const newTaskTitle = "R06 浏览器同步新建正式任务";
const continuedGoal = "R06 浏览器假期前再验证";
const api = "/api/weekly-items";
const planning = (week: string, studentId?: string) => `/planning?weekStart=${week}${studentId ? `&studentId=${studentId}` : ""}`;
const itemRow = (page: Page, goal: string) => page.locator("li[data-list-key]").filter({ hasText: goal });

function watchWrite(page: Page, path: string, method = "POST") {
  return page.waitForResponse(response => response.url() === researchUrl(path) && response.request().method() === method);
}

async function createDialog(page: Page, goal: string) {
  await page.getByRole("button", { name: "新增事项", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "新增事项", exact: true });
  await dialog.getByRole("textbox", { name: "本周目标", exact: true }).fill(goal);
  return dialog;
}

async function createItem(page: Page, dialog: Locator) {
  const saved = watchWrite(page, api);
  await dialog.getByRole("button", { name: "保存事项", exact: true }).click();
  const response = await saved;
  expect(response.status()).toBe(201);
  await expect(dialog).toBeHidden();
  return await response.json() as WeekItem;
}

async function selectExistingTask(page: Page, dialog: Locator, title: string) {
  await dialog.getByRole("radio", { name: "关联已有任务", exact: true }).check();
  await dialog.getByRole("combobox", { name: "关联任务", exact: true }).click();
  await page.getByRole("option", { name: title, exact: true }).click();
}

async function carryDialog(page: Page, goal: string) {
  await itemRow(page, goal).getByRole("button", { name: "延续到下周", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "延续事项", exact: true });
  await expect(dialog).toBeVisible();
  return dialog;
}

async function nextWeek(page: Page, week: string) {
  await page.getByRole("button", { name: "下一周", exact: true }).click();
  await expect(page).toHaveURL(url => url.searchParams.get("weekStart") === week);
}

test("学生可建立三种周计划事项并留存取消结果", async ({ researchPage }) => {
  const data = researchData<Fixture>();
  const student = await researchPage("student");
  await student.goto(researchUrl("/"));
  await student.getByRole("navigation", { name: "主导航" }).getByText("周计划", { exact: true }).click();
  await expect(student).toHaveURL(url => url.pathname === "/planning");
  await student.goto(researchUrl(planning(data.weeks[0])));

  const independentDialog = await createDialog(student, independentGoal);
  await expect(independentDialog.getByRole("radio", { name: "独立事项", exact: true })).toBeChecked();
  const independent = await createItem(student, independentDialog);
  expect(independent.taskId).toBeNull();
  await expect(itemRow(student, independentGoal)).toBeVisible();

  const linkedDialog = await createDialog(student, linkedGoal);
  await selectExistingTask(student, linkedDialog, data.taskTitle);
  const linked = await createItem(student, linkedDialog);
  expect(linked.taskId).toBe(data.taskId);
  await expect(itemRow(student, linkedGoal).locator(`a[href="/tasks/${data.taskId}"]`)).toBeVisible();

  const newTaskDialog = await createDialog(student, newTaskGoal);
  await newTaskDialog.getByRole("radio", { name: "新建任务", exact: true }).check();
  await newTaskDialog.getByRole("textbox", { name: "标题", exact: true }).fill(newTaskTitle);
  const combined = await createItem(student, newTaskDialog);
  expect(combined.taskId).toBeTruthy();
  expect(combined.taskId).not.toBe(data.taskId);
  const taskLink = itemRow(student, newTaskGoal).locator(`a[href="/tasks/${combined.taskId}"]`);
  await taskLink.click();
  await expect(student.getByRole("heading", { name: newTaskTitle, exact: true })).toBeVisible();
  await expect(student.getByText("待确认", { exact: true })).toBeVisible();
  await student.goBack();
  await expect(student).toHaveURL(url => url.pathname === "/planning" && url.searchParams.get("weekStart") === data.weeks[0]);

  const cancelledRow = itemRow(student, independentGoal);
  await cancelledRow.getByRole("button", { name: "调整事项", exact: true }).click();
  const edit = student.getByRole("dialog", { name: "调整事项", exact: true });
  await edit.getByRole("combobox", { name: "执行结果", exact: true }).click();
  await student.getByRole("option", { name: "取消", exact: true }).click();
  const cancelled = watchWrite(student, `${api}/${independent.id}`, "PATCH");
  await edit.getByRole("button", { name: "保存调整", exact: true }).click();
  const response = await cancelled;
  expect(response.status()).toBe(200);
  expect(await response.json()).toMatchObject({ id: independent.id, result: "cancelled" });
  await expect(edit).toBeHidden();
  await student.reload();
  await expect(cancelledRow).toContainText("取消");
  await expect(cancelledRow.getByRole("button", { name: "延续到下周", exact: true })).toHaveCount(0);
});

test("学生跨年延续同一任务时，第二个页面重试仍指向同一后继", async ({ researchPage }) => {
  const data = researchData<Fixture>();
  const student = await researchPage("student");
  const duplicate = await researchPage("student");
  const initialGoal = "R06 浏览器跨年链起点";
  const [firstWeek, secondWeek, thirdWeek] = data.weeks;
  await student.goto(researchUrl(planning(firstWeek)));
  const dialog = await createDialog(student, initialGoal);
  await selectExistingTask(student, dialog, data.taskTitle);
  const first = await createItem(student, dialog);

  const firstCarry = await carryDialog(student, initialGoal);
  await firstCarry.getByRole("textbox", { name: "本周目标", exact: true }).fill(continuedGoal);
  const firstResponse = watchWrite(student, `${api}/${first.id}/carry`);
  await firstCarry.getByRole("button", { name: "保存延续", exact: true }).click();
  const firstResult = await firstResponse;
  expect(firstResult.status()).toBe(201);
  const second = await firstResult.json() as WeekItem;
  expect(second).toMatchObject({ previousId: first.id, taskId: data.taskId, weekStart: secondWeek, carryCount: 1 });
  await expect(firstCarry).toBeHidden();
  await nextWeek(student, secondWeek);
  await duplicate.goto(researchUrl(planning(secondWeek)));

  const nextCarry = await carryDialog(student, continuedGoal);
  const repeatCarry = await carryDialog(duplicate, continuedGoal);
  const nextResponse = watchWrite(student, `${api}/${second.id}/carry`);
  await nextCarry.getByRole("button", { name: "保存延续", exact: true }).click();
  const nextResult = await nextResponse;
  expect(nextResult.status()).toBe(201);
  const third = await nextResult.json() as WeekItem;
  expect(third).toMatchObject({ previousId: second.id, taskId: data.taskId, weekStart: thirdWeek, carryCount: 2 });
  const repeatResponse = watchWrite(duplicate, `${api}/${second.id}/carry`);
  await repeatCarry.getByRole("button", { name: "保存延续", exact: true }).click();
  const repeatResult = await repeatResponse;
  expect(repeatResult.status()).toBe(200);
  expect(await repeatResult.json()).toMatchObject({ id: third.id, previousId: second.id, weekStart: thirdWeek });
  await expect(nextCarry).toBeHidden();
  await expect(repeatCarry).toBeHidden();
  await nextWeek(student, thirdWeek);
  const continued = itemRow(student, continuedGoal);
  await expect(continued).toHaveCount(1);
  await expect(continued.getByText("已延续 2 次", { exact: true })).toBeVisible();
  await expect(continued.locator(`a[href="/tasks/${data.taskId}"]`)).toBeVisible();
  await continued.getByRole("link", { name: `前一项 · ${secondWeek}`, exact: true }).click();
  await expect(student).toHaveURL(url => url.searchParams.get("weekStart") === secondWeek
    && url.searchParams.get("itemId") === second.id);
  await expect(student.locator(`#weekly-item-${second.id}`)).toBeFocused();
  await expect(continued.getByText("已延续 1 次", { exact: true })).toBeVisible();
  await expect(continued.getByRole("button", { name: "延续到下周", exact: true })).toHaveCount(0);

  await continued.getByRole("link", { name: `前一项 · ${firstWeek}`, exact: true }).click();
  await expect(student).toHaveURL(url => url.searchParams.get("weekStart") === firstWeek
    && url.searchParams.get("itemId") === first.id);
  await itemRow(student, initialGoal).getByRole("link", { name: `后一项 · ${secondWeek}`, exact: true }).click();
  await expect(student).toHaveURL(url => url.searchParams.get("weekStart") === secondWeek
    && url.searchParams.get("itemId") === second.id);
  await continued.getByRole("link", { name: `后一项 · ${thirdWeek}`, exact: true }).click();
  await expect(student).toHaveURL(url => url.searchParams.get("weekStart") === thirdWeek
    && url.searchParams.get("itemId") === third.id);
  await expect(student.locator(`#weekly-item-${third.id}`)).toBeFocused();
  await expect(continued.getByText("已延续 2 次", { exact: true })).toBeVisible();
});

test("过期编辑被拒绝后关闭对话框，刷新列表并可继续调整", async ({ researchPage }) => {
  const owner = await researchPage("student");
  const advisor = await researchPage("advisor");
  const data = researchData<Fixture>();
  const initial = "R06 双会话的原周目标";
  const corrected = "R06 导师已经调整的目标";
  const final = "R06 学生刷新后保留的修订";
  const stale = "R06 过期内容不得保存";
  const url = researchUrl(planning(data.weeks[0], data.studentId));
  await owner.goto(url);
  const item = await createItem(owner, await createDialog(owner, initial));
  await advisor.goto(url);

  async function edit(page: Page, goal: string) {
    await itemRow(page, goal).getByRole("button", { name: "调整事项", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "调整事项", exact: true });
    await expect(dialog.getByRole("textbox", { name: "本周目标", exact: true })).toHaveValue(goal);
    return dialog;
  }

  async function save(page: Page, dialog: Locator, goal: string) {
    await dialog.getByRole("textbox", { name: "本周目标", exact: true }).fill(goal);
    const written = watchWrite(page, `${api}/${item.id}`, "PATCH");
    await dialog.getByRole("button", { name: "保存调整", exact: true }).click();
    return written;
  }

  const staleDialog = await edit(owner, initial);
  const advisorDialog = await edit(advisor, initial);
  expect((await save(advisor, advisorDialog, corrected)).status()).toBe(200);
  const denied = await save(owner, staleDialog, stale);
  expect(denied.status()).toBe(409);
  expect(await denied.json()).toMatchObject({ code: "STALE_VERSION" });
  await expect(staleDialog).toBeHidden();
  await expect(owner.getByText("记录已更新，请刷新", { exact: true })).toBeVisible();
  await expect(itemRow(owner, corrected)).toBeVisible();
  await expect(itemRow(owner, stale)).toHaveCount(0);
  const currentDialog = await edit(owner, corrected);
  expect((await save(owner, currentDialog, final)).status()).toBe(200);
  await expect(currentDialog).toBeHidden();
  await expect(itemRow(owner, final)).toBeVisible();
});

test("任务转派、验收或不采纳后，原周事项无法再生成关联后继", async ({ researchPage }) => {
  const { unavailable } = researchData<Fixture>();
  const owner = await researchPage("student");
  await owner.goto(researchUrl(planning(unavailable.week)));
  for (const item of unavailable.items) {
    const dialog = await carryDialog(owner, item.goal);
    const saved = watchWrite(owner, `${api}/${item.id}/carry`);
    await dialog.getByRole("button", { name: "保存延续", exact: true }).click();
    const response = await saved;
    expect(response.status()).toBe(404);
    expect(await response.json()).toMatchObject({ code: "NOT_FOUND" });
    await expect(dialog.getByRole("alert")).toBeVisible();
    await dialog.getByRole("button", { name: "取消", exact: true }).click();
    await expect(dialog).toBeHidden();
    const row = itemRow(owner, item.goal);
    await expect(row).toBeVisible();
    await expect(row.getByRole("link", { name: `后一项 · ${unavailable.following}`, exact: true })).toHaveCount(0);
  }
  await nextWeek(owner, unavailable.following);
  await expect(owner.getByText("本周暂无计划", { exact: true })).toBeVisible();
});

test("他人周计划链接和改派后的旧任务材料按当前授权拒绝", async ({ researchPage }) => {
  const data = researchData<Fixture>();
  const advisor = await researchPage("advisor");
  const owner = await researchPage("student");
  const other = await researchPage("other");
  const url = researchUrl(planning(data.weeks[0], data.studentId));
  const goal = "R06 加做基线和稳定性实验";
  const reason = "R06 私人实验的失败原因";

  await advisor.goto(url);
  await expect(itemRow(advisor, goal)).toContainText(reason);
  await owner.goto(url);
  await expect(itemRow(owner, goal)).toContainText(reason);
  await expect(itemRow(owner, goal).locator(`a[href="${data.oldLink.path}"]`)).toHaveCount(0);

  const denied = other.waitForResponse(response => {
    const request = new URL(response.url());
    return request.pathname === api && request.searchParams.get("studentId") === data.studentId;
  });
  await other.goto(url);
  expect((await denied).status()).toBe(404);
  await expect(other.getByRole("alert")).toBeVisible();
  await expect(other.getByText(goal, { exact: true })).toHaveCount(0);
  await expect(other.getByText(reason, { exact: true })).toHaveCount(0);

  const oldTask = owner.waitForResponse(response => response.url() === researchUrl(`/api${data.oldLink.path}`));
  await owner.goto(researchUrl(data.oldLink.path));
  expect((await oldTask).status()).toBe(404);
  await expect(owner.getByRole("heading", { name: data.oldLink.title, exact: true })).toHaveCount(0);
  expect((await owner.request.get(researchUrl(data.oldLink.file))).status()).toBe(404);
  expect((await other.request.get(researchUrl(data.oldLink.file))).status()).toBe(200);
});
