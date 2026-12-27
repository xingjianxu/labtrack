import { expect, type Page } from "@playwright/test";
import { openGroupedNav, researchData, researchUrl, test } from "./fixtures";

test.use({ actionTimeout: 10_000 });

type ReportFixture = {
  weeks: [string, string, string];
  authorId: string;
  restrictedStudentId: string;
  restrictedSummary: string;
  restrictedTaskTitle: string;
  restrictedVersion: number;
  sharedTaskId: string;
  browserTopicId: string;
  browserTopic: string;
  revokedTitle: string;
  revokedLog: string;
  advisorAttachmentOption: string;
};

const noProgress = "R11 浏览器：本周整理了实验资料，暂无关键进展";
const noNextPlan = "R11 浏览器：等待设备维护结束后再制定安排";
const conclusion = "R11 浏览器手选课题，再次测量后确认误差符合门槛";

function detailPath(student: string, week: string) {
  return `/reports/${student}/${week}`;
}

function summaryInput(page: Page) {
  return page.getByRole("textbox", { name: "工作总结", exact: true });
}

function waitForWrite(page: Page, method: string, path: string) {
  return page.waitForResponse((response) => response.request().method() === method
    && response.url() === researchUrl(`/api${path}`));
}

async function openListEntry(page: Page, path: string) {
  const entries = page.locator(`a[href="${path}"]`);
  await expect(entries).toHaveCount(1);
  await entries.click();
  await expect(page).toHaveURL(researchUrl(path));
}

async function enterFromList(page: Page, path: string, week: string) {
  await page.goto(researchUrl(`/reports?weekStart=${week}`));
  await openListEntry(page, path);
}

async function submitReport(page: Page, path: string, text: string, week: string, hasProgress = false) {
  await summaryInput(page).fill(text);
  if (!hasProgress) await page.getByRole("textbox", { name: "暂无关键进展原因", exact: true }).fill(noProgress);
  await page.getByRole("textbox", { name: "暂无下周安排原因", exact: true }).fill(noNextPlan);

  const response = waitForWrite(page, "POST", `${path}/submit`);
  await page.getByRole("button", { name: "提交周报", exact: true }).click();
  const submitted = await response;
  expect(submitted.status()).toBe(200);
  const data = await submitted.json();
  expect(data).toMatchObject({ state: "submitted", weekStart: week, summary: text });
  await expect(page.getByText("已提交", { exact: true })).toBeVisible();
  return data;
}

test("三周无组会仍能连续填写周报，并发保存保留首个修改", async ({ researchPage }) => {
  test.setTimeout(90_000);
  const data = researchData<ReportFixture>();
  const author = await researchPage("other");
  const competing = await researchPage("other");
  const advisor = await researchPage("advisor");
  const [old, middle, current] = data.weeks;
  const firstPath = detailPath(data.authorId, old);
  const summaries = ["R11 浏览器第一周：复核第一批数据", "R11 浏览器第二周：完成校准准备", "R11 浏览器第三周：整理后续实验"];
  const staleSummary = "R11 浏览器另一窗口的旧版本编辑";

  await test.step("从侧栏找到周报，旧窗口保存收到冲突", async () => {
    await author.goto(researchUrl("/students"));
    await openGroupedNav(author, "过程记录", "周报");
    await expect(author).toHaveURL((url) => url.pathname === "/reports");
    for (const week of [middle, old]) {
      await author.getByRole("button", { name: "上一周", exact: true }).click();
      await expect(author).toHaveURL((url) => url.searchParams.get("weekStart") === week);
    }
    await openListEntry(author, firstPath);
    await competing.goto(researchUrl(firstPath));
    await expect(summaryInput(competing)).toHaveValue("");
    await summaryInput(competing).fill(staleSummary);
    await competing.getByRole("textbox", { name: "关键进展", exact: true }).fill("另一窗口的本地进展");
    await competing.getByRole("button", { name: "添加下周事项" }).click();
    await competing.getByRole("textbox", { name: "下周目标", exact: true }).fill("另一窗口的本地下周计划");
    await summaryInput(author).fill(summaries[0]);

    const winning = waitForWrite(author, "PUT", firstPath);
    await author.getByRole("button", { name: "保存草稿", exact: true }).click();
    const winner = await winning;
    expect(winner.status()).toBe(200);
    expect(await winner.json()).toMatchObject({ state: "draft", summary: summaries[0] });

    const losing = waitForWrite(competing, "PUT", firstPath);
    await competing.getByRole("button", { name: "保存草稿", exact: true }).click();
    const loser = await losing;
    expect(loser.status()).toBe(409);
    expect(await loser.json()).toMatchObject({ code: "STALE_VERSION" });
    await expect(competing.getByText(/记录已更新|周报已更新|请刷新/).first()).toBeVisible();
    await expect(summaryInput(competing)).toHaveValue(staleSummary);
    await competing.getByRole("button", { name: "查看最新版" }).click();
    await expect(competing.getByText(summaries[0], { exact: true })).toBeVisible();
    await expect(summaryInput(competing)).toHaveValue(staleSummary);
    await expect(competing.getByRole("textbox", { name: "关键进展", exact: true })).toHaveValue("另一窗口的本地进展");
    await expect(competing.getByRole("textbox", { name: "下周目标", exact: true })).toHaveValue("另一窗口的本地下周计划");

    await competing.getByRole("navigation", { name: "主导航" }).getByText("学生名册", { exact: true }).click();
    const leave = competing.getByRole("alertdialog", { name: "离开编辑？" });
    await leave.getByRole("button", { name: "继续编辑" }).click();
    await expect(summaryInput(competing)).toHaveValue(staleSummary);
    await competing.getByRole("button", { name: "放弃草稿并载入最新版" }).click();
    await expect(summaryInput(competing)).toHaveValue(summaries[0]);
    await expect(competing.getByRole("textbox", { name: "下周目标", exact: true })).toHaveCount(0);
    await author.reload();
    await expect(summaryInput(author)).toHaveValue(summaries[0]);
  });

  await test.step("从原周提交前两份相邻周报", async () => {
    await submitReport(author, firstPath, summaries[0], old);
    const path = detailPath(data.authorId, middle);
    await enterFromList(author, path, middle);
    const nextPlan = author.getByRole("region", { name: "下周计划", exact: true });
    await nextPlan.getByRole("button", { name: "添加下周事项" }).click();
    await nextPlan.getByRole("textbox", { name: "下周目标", exact: true }).fill("验证周报保存锁定嵌套任务字段");
    await nextPlan.getByRole("combobox", { name: "计划类型", exact: true }).click();
    await author.getByRole("option", { name: "新建任务", exact: true }).click();
    const taskDescription = nextPlan.locator('[aria-label="说明"]');
    await taskDescription.fill("提交时的任务说明");
    const save = author.getByRole("button", { name: "保存草稿", exact: true });
    const release = Promise.withResolvers<void>();
    const committed = Promise.withResolvers<number>();
    await author.route(researchUrl(`/api${path}`), async (route) => {
      const response = await route.fetch();
      committed.resolve(response.status());
      await release.promise;
      await route.fulfill({ response });
    }, { times: 1 });
    try {
      await save.click();
      expect(await committed.promise).toBe(200);
      expect(await taskDescription.evaluate((input) => {
        input.focus();
        return document.activeElement === input;
      })).toBe(false);
      await author.keyboard.insertText("保存等待时尝试添加的文本");
      await expect(taskDescription).toHaveValue("提交时的任务说明");
    } finally {
      release.resolve();
    }
    await expect(save).toBeEnabled();
    await expect(taskDescription).toHaveValue("提交时的任务说明");
    await nextPlan.getByRole("button", { name: "移除下周事项", exact: true }).click();
    await submitReport(author, path, summaries[1], middle);
  });

  await test.step("移除失权引用和计划链接，从页面手选无任务来源进展的课题", async () => {
    const path = detailPath(data.authorId, current);
    await enterFromList(author, path, current);
    await expect(author.getByText("进展来源已不可用", { exact: true })).toBeVisible();
    await expect(author.getByText("下周计划关联任务已不可用", { exact: true })).toBeVisible();
    await expect(author.getByText(data.revokedTitle, { exact: true })).toHaveCount(0);
    await expect(author.getByText(data.revokedLog, { exact: true })).toHaveCount(0);
    await author.getByRole("button", { name: "移除失权进展", exact: true }).click();
    await author.getByRole("button", { name: "移除下周事项", exact: true }).click();

    await author.getByRole("textbox", { name: "关键进展", exact: true }).fill(conclusion);
    const source = author.getByRole("combobox", { name: "进展来源", exact: true });
    await source.click();
    await expect(author.getByRole("option", { name: "无来源", exact: true })).toBeVisible();
    await expect(author.getByRole("option", { name: data.advisorAttachmentOption, exact: true })).toHaveCount(0);
    await author.getByRole("option", { name: "无来源", exact: true }).click();
    await author.getByRole("combobox", { name: "进展归属课题", exact: true }).click();
    await author.getByRole("option", { name: data.browserTopic, exact: true }).click();

    const save = waitForWrite(author, "PUT", path);
    await author.getByRole("button", { name: "保存草稿", exact: true }).click();
    const saved = await save;
    expect(saved.status()).toBe(200);
    expect(await saved.json()).toMatchObject({
      nextPlans: [], progressDraft: [{ conclusion, topicId: data.browserTopicId }],
    });
    const submitted = await submitReport(author, path, summaries[2], current, true);
    expect(submitted.progress).toEqual([
      expect.objectContaining({ conclusion, topicId: data.browserTopicId, taskId: null, sourceKind: "report", valid: true }),
    ]);
  });

  await test.step("导师从周报名册连续核对三份报告", async () => {
    for (const [index, week] of data.weeks.entries()) {
      const path = detailPath(data.authorId, week);
      await enterFromList(advisor, path, week);
      await expect(advisor.getByText(summaries[index], { exact: true })).toBeVisible();
      await expect(advisor.getByRole("button", { name: "保存草稿", exact: true })).toHaveCount(0);
    }
  });
});

test("课题协作者可读共用任务，报告和历史链接仍受限", async ({ researchPage }) => {
  const data = researchData<ReportFixture>();
  const collaborator = await researchPage("other");
  const admin = await researchPage("admin");
  const path = `${detailPath(data.restrictedStudentId, data.weeks[0])}?version=${data.restrictedVersion}`;

  await collaborator.goto(researchUrl(`/tasks/${data.sharedTaskId}`));
  await expect(collaborator.getByText(data.restrictedTaskTitle, { exact: true }).first()).toBeVisible();
  const collaboratorRead = collaborator.waitForResponse((response) => response.url() === researchUrl(`/api${path}`));
  await collaborator.goto(researchUrl(path));
  expect((await collaboratorRead).status()).toBe(404);
  await expect(collaborator.getByText(/记录不存在|无法读取|无权/).first()).toBeVisible();
  await expect(collaborator.getByText(data.restrictedSummary, { exact: true })).toHaveCount(0);
  await expect(summaryInput(collaborator)).toHaveCount(0);

  await admin.goto(researchUrl(path));
  await expect(admin.getByText("仅在组学生和导师可使用周报", { exact: true })).toBeVisible();
  await expect(summaryInput(admin)).toHaveCount(0);
  await expect(admin.getByRole("button", { name: "周报", exact: true })).toHaveCount(0);
  const forbidden = await admin.request.get(researchUrl(`/api${path}`));
  expect(forbidden.status()).toBe(403);
  expect(await forbidden.json()).toMatchObject({ code: "FORBIDDEN" });
});
