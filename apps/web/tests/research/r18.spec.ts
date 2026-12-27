import { expect, type Page } from "@playwright/test";
import { researchData, researchUrl, test } from "./fixtures";

type Presentation = { meetingId: string; presentationId: string };
type Fixture = {
  report: Presentation;
  nextReport: Presentation;
  pendingTitle: string;
  pendingId: string;
  siblingId: string;
  assignedTitle: string;
  oldDue: string;
  newDue: string;
};

const publicQuestion = "R18 公开提问：本次用了哪类对照？";
const publicAnswer = "R18 公开回答：使用同批对照。";

function decisionResponse(page: Page, report: Presentation) {
  return page.waitForResponse((response) => new URL(response.url()).pathname
    === `/api/presentations/${report.presentationId}/decisions` && response.request().method() === "POST");
}

async function openAgenda(page: Page, report: Presentation, action: string, hash = "") {
  await page.goto(researchUrl(`/meetings/${report.meetingId}`));
  await page.getByRole("button", { name: action, exact: true }).click();
  await expect(page).toHaveURL(researchUrl(`/presentations/${report.presentationId}${hash}`));
}

async function chooseDecision(page: Page, taskTitle: string, action: string, matching?: { target: string; other: string }) {
  const decisions = page.getByRole("region", { name: "组会决定", exact: true });
  await decisions.getByRole("button", { name: "记录决定", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "记录决定", exact: true });
  await dialog.getByRole("combobox", { name: "已有任务", exact: true }).click();
  if (matching) {
    const options = page.getByRole("option").filter({ hasText: taskTitle });
    await expect(options).toHaveCount(2);
    await expect(options.filter({ hasText: matching.other.slice(0, 8) })).toBeVisible();
    await options.filter({ hasText: matching.target.slice(0, 8) }).click();
  } else {
    await page.getByRole("option", { name: taskTitle, exact: true }).click();
  }
  await dialog.getByRole("combobox", { name: "决定", exact: true }).click();
  await page.getByRole("option", { name: action, exact: true }).click();
  return dialog;
}

test("导师从议程确认和交办，学生打开通知并在下次回顾对照期限", async ({ researchPage }) => {
  const {
    report, nextReport, pendingTitle, pendingId, siblingId, assignedTitle, oldDue, newDue,
  } = researchData<Fixture>();
  const advisor = await researchPage("advisor");
  const student = await researchPage("student");
  const attendee = await researchPage("other");
  const admin = await researchPage("admin");

  await openAgenda(advisor, report, "组会决定", "#meeting-decisions");
  const decisions = advisor.getByRole("region", { name: "组会决定", exact: true });
  const advisorRecap = advisor.getByRole("region", { name: "会前回顾", exact: true });
  const priorTask = advisorRecap.getByRole("region", { name: "上次决定", exact: true })
    .locator(`a[href="/tasks/${pendingId}"]`).locator("../..");
  await expect(priorTask.getByText("待确认", { exact: true })).toBeVisible();

  const confirm = await chooseDecision(advisor, pendingTitle, "确认任务", { target: pendingId, other: siblingId });
  const taskDetailLink = confirm.getByRole("link", { name: "查看任务详情", exact: true });
  await expect(taskDetailLink).toHaveAttribute("href", `/tasks/${pendingId}`);
  await expect(taskDetailLink).toHaveAttribute("target", "_blank");
  const confirmed = decisionResponse(advisor, report);
  await confirm.getByRole("button", { name: "保存决定", exact: true }).click();
  const confirmation = await confirmed;
  expect(confirmation.status()).toBe(201);
  expect(await confirmation.json()).toMatchObject({ taskId: pendingId, current: { confirmation: "confirmed" } });
  await expect(decisions).toHaveCount(1);
  await expect(advisorRecap).toHaveCount(1);
  await expect(priorTask).toBeVisible();
  await expect(priorTask.getByText("待确认", { exact: true })).toHaveCount(0);
  await expect(decisions.getByRole("link", { name: pendingTitle, exact: true })).toBeVisible();
  const sibling = await advisor.request.get(researchUrl(`/api/tasks/${siblingId}`));
  expect(sibling.status()).toBe(200);
  expect(await sibling.json()).toMatchObject({ task: { id: siblingId, confirmation: "pending" }, timeline: [{ kind: "created" }] });

  await decisions.getByRole("button", { name: "交办任务", exact: true }).click();
  const assignment = advisor.getByRole("dialog", { name: "交办任务", exact: true });
  await assignment.getByRole("textbox", { name: "标题", exact: true }).fill(assignedTitle);
  await assignment.getByRole("textbox", { name: "预期成果", exact: true }).fill("完成浏览器交办的两组样品对照");
  const deadline = assignment.getByRole("combobox", { name: "截止日期", exact: true });
  await deadline.fill(oldDue);
  await deadline.press("Tab");
  const assigned = decisionResponse(advisor, report);
  let release = () => {};
  const hold = new Promise<void>((resolve) => { release = resolve; });
  await advisor.route(`**/api/presentations/${report.presentationId}/decisions`, async (route) => {
    if (route.request().method() === "POST") await hold;
    await route.continue();
  }, { times: 1 });
  try {
    await assignment.getByRole("button", { name: "创建任务", exact: true }).click();
    await expect(assignment.locator("form")).toHaveJSProperty("inert", true);
    await expect(assignment.getByRole("button", { name: "取消", exact: true })).toBeDisabled();
  } finally {
    release();
  }
  const response = await assigned;
  expect(response.status()).toBe(201);
  const { taskId, then } = await response.json();
  expect(then.dueDate).toBe(oldDue);
  const taskPage = researchUrl(`/tasks/${taskId}`);
  await expect(decisions.getByRole("link", { name: assignedTitle, exact: true })).toBeVisible();

  await student.goto(researchUrl("/notifications"));
  const inbox = student.getByRole("list", { name: "通知", exact: true });
  const newAssignment = inbox.getByRole("listitem")
    .filter({ has: student.getByText("有新的交办任务", { exact: true }) }).first();
  await newAssignment.getByRole("button", { name: "查看任务", exact: true }).click();
  await expect(student).toHaveURL(taskPage);
  await expect(student.getByRole("heading", { name: assignedTitle, exact: true })).toBeVisible();
  await expect(student.getByText("完成浏览器交办的两组样品对照", { exact: true })).toBeVisible();

  const edit = await chooseDecision(advisor, assignedTitle, "调整截止日期");
  const revisedDeadline = edit.getByRole("combobox", { name: "新截止日期", exact: true });
  await revisedDeadline.fill(newDue);
  await revisedDeadline.press("Tab");
  const saved = decisionResponse(advisor, report);
  await edit.getByRole("button", { name: "保存决定", exact: true }).click();
  const adjustment = await saved;
  expect(adjustment.status()).toBe(201);
  expect(await adjustment.json()).toMatchObject({ taskId, current: { dueDate: newDue } });
  await expect(edit).toHaveCount(0);
  await expect(advisorRecap).toHaveCount(1);
  await expect(decisions).toHaveCount(1);
  const assignmentCard = decisions.getByText(`原截止日 ${oldDue}`, { exact: true }).locator("../..");
  await expect(assignmentCard.getByRole("link", { name: assignedTitle, exact: true })).toBeVisible();
  await expect(assignmentCard.getByText(`当前截止日 ${newDue}`, { exact: true })).toBeVisible();

  const followUp = await chooseDecision(advisor, assignedTitle, "继续跟进");
  const followUpNote = "R18 浏览器会后核对记录";
  await followUp.getByRole("textbox", { name: "私人说明", exact: true }).fill(followUpNote);
  const reviewDate = followUp.getByRole("combobox", { name: "复查日期", exact: true });
  await reviewDate.fill(newDue);
  await reviewDate.press("Tab");
  const followUpSaved = decisionResponse(advisor, report);
  await followUp.getByRole("button", { name: "保存决定", exact: true }).click();
  const followed = await followUpSaved;
  expect(followed.status()).toBe(201);
  expect(await followed.json()).toMatchObject({ taskId, note: followUpNote, reviewOn: newDue, decision: "follow_up" });
  await expect(decisions.getByText(followUpNote, { exact: true })).toBeVisible();
  await expect(decisions.getByText(`复查日期 ${newDue}`, { exact: true })).toBeVisible();
  await expect(advisorRecap).toHaveCount(1);
  await expect(decisions).toHaveCount(1);

  await student.goto(researchUrl(`/meetings/${nextReport.meetingId}`));
  await student.getByRole("button", { name: "会前回顾", exact: true }).click();
  const recap = student.getByRole("region", { name: "会前回顾", exact: true });
  await expect(recap.getByRole("link", { name: "上次有效工作汇报", exact: true }))
    .toHaveAttribute("href", `/presentations/${report.presentationId}`);
  const previous = recap.getByRole("region", { name: "上次决定", exact: true });
  const priorAssignment = previous.getByText(`原截止日 ${oldDue}`, { exact: true }).locator("../..");
  await expect(priorAssignment.getByRole("link", { name: assignedTitle, exact: true })).toBeVisible();
  await expect(priorAssignment.getByText(`当前截止日 ${newDue}`, { exact: true })).toBeVisible();

  await openAgenda(attendee, report, "查看材料");
  await expect(attendee.getByText(publicQuestion, { exact: true })).toBeVisible();
  await expect(attendee.getByText(publicAnswer, { exact: true })).toBeVisible();
  await expect(attendee.getByRole("region", { name: "组会决定", exact: true })).toHaveCount(0);
  await expect(attendee.getByText(assignedTitle, { exact: true })).toHaveCount(0);
  const direct = await attendee.request.get(researchUrl(`/api/presentations/${report.presentationId}/decisions`));
  expect(direct.status()).toBe(403);
  expect(await direct.text()).not.toContain(assignedTitle);
  await attendee.goto(taskPage);
  await expect(attendee.getByRole("heading", { name: "任务详情", exact: true })).toBeVisible();
  await expect(attendee.getByRole("heading", { name: assignedTitle, exact: true })).toHaveCount(0);

  await openAgenda(admin, report, "维护 / 查看");
  await expect(admin.getByRole("button", { name: "记录决定", exact: true })).toHaveCount(0);
  await expect(admin.getByRole("button", { name: "交办任务", exact: true })).toHaveCount(0);
  expect((await admin.request.get(researchUrl(`/api/presentations/${report.presentationId}/decisions`))).status())
    .toBe(403);
});
