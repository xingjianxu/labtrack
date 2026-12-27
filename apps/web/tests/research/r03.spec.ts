import { expect, type Page } from "@playwright/test";
import { researchData, researchUrl, test } from "./fixtures";

type Fixture = { today: string; declined: { path: string; file: string }; batch: [string, string] };

function confirmationResponse(page: Page) {
  return page.waitForResponse(response => response.url() === researchUrl("/api/tasks/confirmations")
    && response.request().method() === "POST");
}

async function unread(page: Page) {
  const response = await page.request.get(researchUrl("/api/notifications"));
  expect(response.ok()).toBe(true);
  return (await response.json()).unreadCount as number;
}

async function selectAcceptance(page: Page) {
  await page.getByRole("button", { name: "确认任务", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "确认任务", exact: true });
  await dialog.getByRole("combobox", { name: "处理方式", exact: true }).click();
  await page.getByRole("option", { name: "确认并验收", exact: true }).click();
  return dialog.getByRole("button", { name: "确认并验收", exact: true });
}

test("学生完成待确认任务，导师看到按期提交并确认验收，重复裁决被拒绝", async ({ researchPage }) => {
  const { today } = researchData<Fixture>();
  const student = await researchPage("student");
  const advisor = await researchPage("advisor");
  const peer = await researchPage("peer");
  const title = "浏览器学生自建当日交付";

  await student.goto(researchUrl("/tasks"));
  await student.getByRole("button", { name: "新建任务", exact: true }).click();
  const create = student.getByRole("dialog", { name: "新建任务" });
  await create.getByRole("textbox", { name: "标题" }).fill(title);
  await create.getByRole("textbox", { name: "预期成果" }).fill("包含对照的实验报告");
  await create.getByRole("combobox", { name: "截止日期", exact: true }).fill(today);
  await create.getByRole("button", { name: "创建任务", exact: true }).click();
  await expect(student).toHaveURL(/\/tasks\/[\w-]+$/);
  await expect(student.getByRole("heading", { name: title, exact: true })).toBeVisible();
  await expect(student.getByText("包含对照的实验报告", { exact: true })).toBeVisible();
  await expect(student.getByText("待确认", { exact: true })).toBeVisible();
  await expect(student.getByRole("button", { name: "确认任务", exact: true })).toHaveCount(0);

  await student.getByRole("button", { name: "开始任务", exact: true }).click();
  await student.getByRole("button", { name: "新增日志", exact: true }).click();
  const log = student.getByRole("dialog", { name: "新增日志" });
  await log.locator("[contenteditable='true']").fill("浏览器实际保存的进度日志");
  await log.getByRole("button", { name: "保存日志" }).click();
  await expect(log).toHaveCount(0);
  await expect(student.getByText("浏览器实际保存的进度日志", { exact: true })).toBeVisible();
  await student.getByRole("button", { name: "提交验收", exact: true }).click();
  await expect(student.getByRole("button", { name: "撤回提交", exact: true })).toBeVisible();
  await expect(student.getByRole("button", { name: "新增日志", exact: true })).toHaveCount(0);

  await advisor.goto(researchUrl("/tasks"));
  await advisor.getByRole("link", { name: title, exact: true }).click();
  await expect(advisor.getByText("按期提交，等待验收", { exact: true })).toBeVisible();
  await expect(advisor.getByText("浏览器实际保存的进度日志", { exact: true })).toBeVisible();

  await peer.goto(advisor.url());
  const staleAcceptance = await selectAcceptance(peer);
  const acceptance = await selectAcceptance(advisor);
  const before = await unread(student);
  const accepted = confirmationResponse(advisor);
  await acceptance.click();
  const response = await accepted;
  expect(response.status()).toBe(200);
  await expect(advisor.getByText("已完成", { exact: true })).toBeVisible();
  await expect(advisor.getByRole("button", { name: "确认任务", exact: true })).toHaveCount(0);
  const submission = advisor.getByRole("region", { name: "提交记录", exact: true });
  const [finalDetail] = await response.json();
  await expect(submission.getByText("按期提交", { exact: true })).toBeVisible();
  await expect(submission.locator("time[datetime]")).toHaveAttribute("datetime", finalDetail.submissions[0].acceptedAt);
  const after = await unread(student);
  expect(after).toBeGreaterThan(before);

  const repeated = confirmationResponse(peer);
  await staleAcceptance.click();
  expect((await repeated).status()).toBe(409);
  await expect(peer.getByText(/记录已更新|此任务已完成确认裁决/)).toBeVisible();
  expect(await unread(student)).toBe(after);
});

test("导师通过到期和确认筛选选择任务并批量确认", async ({ researchPage }) => {
  const { batch: [due, overdue] } = researchData<Fixture>();
  const advisor = await researchPage("advisor");
  await advisor.goto(researchUrl("/tasks"));
  const list = advisor.getByRole("region", { name: "任务列表", exact: true });
  await list.getByRole("textbox", { name: "搜索任务标题" }).fill("浏览器批量");
  const links = list.getByRole("link", { name: /^浏览器批量/ });
  await expect(links).toHaveCount(2);

  const deadline = list.getByRole("combobox", { name: "截止日期", exact: true });
  const batch = list.getByRole("button", { name: /^批量确认/ });
  const dueSelection = list.getByRole("checkbox", { name: `选择${due}`, exact: true });
  const overdueSelection = list.getByRole("checkbox", { name: `选择${overdue}`, exact: true });
  await deadline.click();
  await advisor.getByRole("option", { name: "今日到期", exact: true }).click();
  await expect(links).toHaveText([due]);
  await dueSelection.check();
  await expect(batch).toBeVisible();
  await deadline.click();
  await advisor.getByRole("option", { name: "已超期", exact: true }).click();
  await expect(links).toHaveText([overdue]);
  await expect(batch).toHaveCount(0);
  await overdueSelection.check();
  await deadline.hover();
  await deadline.locator("..").getByRole("button", { name: "清除选择" }).click();
  await expect(batch).toHaveCount(0);
  await expect(dueSelection).not.toBeChecked();
  await expect(overdueSelection).not.toBeChecked();

  await list.getByRole("button", { name: /^(更多)?筛选$/ }).click();
  await list.getByRole("combobox", { name: "确认状态", exact: true }).click();
  await advisor.getByRole("option", { name: "待确认", exact: true }).click();
  await expect(links).toHaveCount(2);
  await dueSelection.check();
  await overdueSelection.check();
  await batch.click();
  const accepted = confirmationResponse(advisor);
  await advisor.getByRole("dialog").getByRole("button", { name: "确认", exact: true }).click();
  expect((await accepted).status()).toBe(200);
  await expect(links).toHaveCount(0);
});

test("旧任务和附件链接在无权限身份下仍被拒绝", async ({ researchPage }) => {
  const { declined, today } = researchData<Fixture>();
  const advisor = await researchPage("advisor");
  const owner = await researchPage("other");
  const outsider = await researchPage("student");
  const title = "不采纳后保留材料";
  await advisor.goto(researchUrl("/research"));
  await advisor.getByRole("button", { name: "展开 学生乙", exact: true }).click();
  const changes = advisor.getByRole("region", { name: "已结任务的待审改期", exact: true });
  await changes.getByRole("link", { name: title, exact: true }).click();
  await expect(advisor).toHaveURL(researchUrl(declined.path));
  await advisor.getByRole("button", { name: "批准改期", exact: true }).click();
  const approved = advisor.waitForResponse(response => response.request().method() === "POST"
    && response.url().startsWith(researchUrl(`/api${declined.path}/deadline-requests/`))
    && response.url().endsWith("/decision"));
  await advisor.getByRole("dialog", { name: "批准改期" }).getByRole("button", { name: "批准改期", exact: true }).click();
  const result = await approved;
  expect(result.status()).toBe(200);
  const approvedDetail = await result.json();
  expect(approvedDetail.task).toMatchObject({ confirmation: "declined", status: "pending_review", dueDate: today });
  expect(approvedDetail.pendingDeadlineRequest).toBeUndefined();
  expect(approvedDetail.submissions[0].dueAtSubmission).toBe(approvedDetail.task.originalDueDate);

  await owner.goto(advisor.url());
  await expect(owner.getByRole("heading", { name: title, exact: true })).toBeVisible();
  await expect(owner.getByText("未采纳", { exact: true })).toBeVisible();
  await expect(owner.getByText("受限的进度正文", { exact: true })).toBeVisible();
  await expect(owner.getByText("与既有对照重复", { exact: true })).toBeVisible();
  const attachment = owner.getByRole("link", { name: "declined.pdf", exact: true });
  await expect(attachment).toHaveAttribute("href", declined.file);

  const denied = outsider.waitForResponse(response => response.url() === researchUrl(`/api${declined.path}`));
  await outsider.goto(researchUrl(declined.path));
  expect((await denied).status()).toBe(404);
  await expect(outsider.getByRole("alert")).toBeVisible();
  await expect(outsider.getByText("受限的进度正文", { exact: true })).toHaveCount(0);
  expect((await outsider.request.get(researchUrl(declined.file))).status()).toBe(404);
});
