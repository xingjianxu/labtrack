import { expect, type Locator, type Page } from "@playwright/test";
import { researchData, researchUrl, test } from "./fixtures";

type Fixture = {
  studentId: string;
  taskId: string;
  taskTitle: string;
  weeks: [string, string, string];
  oldLink: { path: string; file: string; title: string };
};

type WeekItem = {
  id: string;
  taskId: string | null;
  previousId: string | null;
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
  expect(second).toMatchObject({ previousId: first.id, taskId: data.taskId, weekStart: secondWeek });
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
  expect(third).toMatchObject({ previousId: second.id, taskId: data.taskId, weekStart: thirdWeek });
  const repeatResponse = watchWrite(duplicate, `${api}/${second.id}/carry`);
  await repeatCarry.getByRole("button", { name: "保存延续", exact: true }).click();
  const repeatResult = await repeatResponse;
  expect(repeatResult.status()).toBe(200);
  expect(await repeatResult.json()).toMatchObject({ id: third.id, previousId: second.id, weekStart: thirdWeek });
  await expect(nextCarry).toBeHidden();
  await expect(repeatCarry).toBeHidden();
  await nextWeek(student, thirdWeek);
  await expect(itemRow(student, continuedGoal)).toHaveCount(1);
  await expect(itemRow(student, continuedGoal).locator(`a[href="/tasks/${data.taskId}"]`)).toBeVisible();
  await student.getByRole("button", { name: "上一周", exact: true }).click();
  await expect(student).toHaveURL(url => url.searchParams.get("weekStart") === secondWeek);
  await expect(itemRow(student, continuedGoal).getByRole("button", { name: "延续到下周", exact: true })).toHaveCount(0);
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
