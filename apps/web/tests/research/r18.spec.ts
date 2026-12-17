import { expect, type Page } from "@playwright/test";
import { researchData, researchUrl, test } from "./fixtures";

type Presentation = { meetingId: string; presentationId: string };
type Fixture = {
  report: Presentation;
  nextReport: Presentation;
  pendingTitle: string;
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

async function openAgenda(page: Page, report: Presentation, action: string) {
  await page.goto(researchUrl(`/meetings/${report.meetingId}`));
  await page.getByRole("button", { name: action, exact: true }).click();
  await expect(page).toHaveURL(researchUrl(`/presentations/${report.presentationId}`));
}

test("导师从议程确认和交办，学生打开通知并在下次回顾对照期限", async ({ researchPage }) => {
  const { report, nextReport, pendingTitle, assignedTitle, oldDue, newDue } = researchData<Fixture>();
  const advisor = await researchPage("advisor");
  const student = await researchPage("student");
  const attendee = await researchPage("other");
  const admin = await researchPage("admin");

  await openAgenda(advisor, report, "维护 / 查看");
  const decisions = advisor.getByRole("region", { name: "组会决定", exact: true });
  await decisions.getByRole("button", { name: "确认任务", exact: true }).click();
  const confirm = advisor.getByRole("dialog", { name: "确认任务", exact: true });
  await confirm.getByRole("combobox", { name: "任务", exact: true }).click();
  await advisor.getByRole("option", { name: pendingTitle, exact: true }).click();
  const confirmed = decisionResponse(advisor, report);
  await confirm.getByRole("button", { name: "确认任务", exact: true }).click();
  expect((await confirmed).status()).toBe(201);
  await expect(decisions.getByRole("link", { name: pendingTitle, exact: true })).toBeVisible();

  await decisions.getByRole("button", { name: "交办任务", exact: true }).click();
  const assignment = advisor.getByRole("dialog", { name: "交办任务", exact: true });
  await assignment.getByRole("textbox", { name: "标题", exact: true }).fill(assignedTitle);
  await assignment.getByRole("textbox", { name: "预期成果", exact: true }).fill("完成浏览器交办的两组样品对照");
  const deadline = assignment.getByRole("combobox", { name: "截止日期", exact: true });
  await deadline.fill(oldDue);
  await deadline.press("Enter");
  const assigned = decisionResponse(advisor, report);
  await assignment.getByRole("button", { name: "交办任务", exact: true }).click();
  const response = await assigned;
  expect(response.status()).toBe(201);
  const { taskId } = await response.json();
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

  await decisions.getByRole("link", { name: assignedTitle, exact: true }).click();
  await expect(advisor).toHaveURL(taskPage);
  await advisor.getByRole("button", { name: "编辑任务", exact: true }).click();
  const edit = advisor.getByRole("dialog", { name: "编辑任务", exact: true });
  const revisedDeadline = edit.getByRole("combobox", { name: "截止日期", exact: true });
  await revisedDeadline.fill(newDue);
  await revisedDeadline.press("Enter");
  const saved = advisor.waitForResponse((result) => new URL(result.url()).pathname === `/api/tasks/${taskId}`
    && result.request().method() === "PATCH");
  await edit.getByRole("button", { name: "保存", exact: true }).click();
  expect((await saved).status()).toBe(200);
  await expect(edit).toHaveCount(0);

  await student.goto(researchUrl(`/meetings/${nextReport.meetingId}`));
  await student.getByRole("button", { name: "会前回顾", exact: true }).click();
  const recap = student.getByRole("region", { name: "会前回顾", exact: true });
  await expect(recap.getByRole("link", { name: "上次有效工作汇报", exact: true }))
    .toHaveAttribute("href", `/presentations/${report.presentationId}`);
  const previous = recap.getByText("上次决定", { exact: true }).locator("..");
  await expect(previous.getByRole("link", { name: assignedTitle, exact: true })).toBeVisible();
  await expect(previous.getByText(new RegExp(`原截止日[：: ]*${oldDue}`))).toBeVisible();
  await expect(previous.getByText(new RegExp(`当前截止日[：: ]*${newDue}`))).toBeVisible();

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
  await expect(admin.getByRole("button", { name: "确认任务", exact: true })).toHaveCount(0);
  await expect(admin.getByRole("button", { name: "交办任务", exact: true })).toHaveCount(0);
  expect((await admin.request.get(researchUrl(`/api/presentations/${report.presentationId}/decisions`))).status())
    .toBe(403);
});
