import { expect, type Page } from "@playwright/test";
import { researchData, researchUrl, test } from "./fixtures";

type Fixture = {
  studentId: string;
  advisorName: string;
  retiredId: string;
  day: string;
  week: string;
  taskId: string;
  taskTitle: string;
  taskLog: string;
  journalText: string;
  reportSummary: string;
  meetingId: string;
  meetingTitle: string;
  meetingNote: string;
};

async function expectNoRetiredEntry(page: Page) {
  await expect(page.locator('a[href^="/guidance"]')).toHaveCount(0);
  await expect(page.getByText(/^(请求导师帮助|查看私密指导|查看私人指导|任务讨论|分享摘录)$/)).toHaveCount(0);
}

test("学生和导师从原入口操作任务与日志，旧指导链接提示找不到页面", async ({ researchPage }) => {
  const data = researchData<Fixture>();
  const student = await researchPage("student");
  const advisor = await researchPage("advisor");
  const journal = researchUrl(`/journals?studentId=${data.studentId}&date=${data.day}`);
  for (const page of [student, advisor]) {
    await page.goto(researchUrl(`/guidance?id=${data.retiredId}`));
    await expect(page.getByRole("main").getByRole("status").getByText("找不到页面", { exact: true })).toBeVisible();
    await expect(page.getByRole("navigation", { name: "主导航" }).getByText("指导", { exact: true })).toHaveCount(0);
    await expectNoRetiredEntry(page);

    await page.goto(researchUrl(`/tasks/${data.taskId}`));
    await expect(page.getByRole("heading", { name: data.taskTitle, exact: true })).toBeVisible();
    await expect(page.getByText(data.taskLog, { exact: true })).toBeVisible();
    await expectNoRetiredEntry(page);

    await page.goto(journal);
    await expect(page.getByRole("textbox", { name: "实验日志正文", exact: true })
      .getByText(data.journalText, { exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "查看留言", exact: true })).toBeVisible();
    await expectNoRetiredEntry(page);
  }
});

test("周报、组会跟进及导师档案仍可从浏览器查看", async ({ researchPage }) => {
  const data = researchData<Fixture>();
  const student = await researchPage("student");
  const advisor = await researchPage("advisor");

  await student.goto(researchUrl("/my-research"));
  await expect(student.getByRole("link", { name: "写实验日志", exact: true })).toBeVisible();
  await expect(student.getByRole("link", { name: "填写周报", exact: true })).toBeVisible();
  await expectNoRetiredEntry(student);

  await student.goto(researchUrl(`/reports/${data.studentId}/${data.week}`));
  await expect(student.getByText(data.reportSummary, { exact: true })).toBeVisible();
  await expect(student.getByText("私密指导", { exact: true })).toHaveCount(0);
  await expectNoRetiredEntry(student);

  await advisor.goto(researchUrl(`/people/${data.studentId}`));
  await expect(advisor.getByRole("link", { name: data.advisorName, exact: true }).first()).toBeVisible();
  await expect(advisor.getByText("指导导师", { exact: true })).toBeVisible();
  await expectNoRetiredEntry(advisor);

  await advisor.goto(researchUrl(`/meetings/${data.meetingId}`));
  await expect(advisor.getByRole("heading", { name: data.meetingTitle, exact: true })).toBeVisible();
  await advisor.getByRole("button", { name: "组会决定", exact: true }).click();
  const decisions = advisor.getByRole("region", { name: "组会决定", exact: true });
  await expect(decisions.getByText(data.meetingNote, { exact: true })).toBeVisible();
  await expectNoRetiredEntry(advisor);

  await decisions.getByRole("button", { name: "记录决定", exact: true }).click();
  const dialog = advisor.getByRole("dialog", { name: "记录决定", exact: true });
  await expect(dialog.getByRole("combobox", { name: "已有任务", exact: true })).toBeVisible();
  await expect(dialog.getByRole("combobox", { name: "私人指导来源", exact: true })).toHaveCount(0);
});
