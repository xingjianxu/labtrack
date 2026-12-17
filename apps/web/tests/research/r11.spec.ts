import { expect, type Page } from "@playwright/test";
import { researchData, researchUrl, test } from "./fixtures";

test.use({ actionTimeout: 10_000 });

type ReportFixture = {
  weeks: [string, string, string];
  authorId: string;
  restrictedStudentId: string;
  restrictedSummary: string;
  restrictedTaskTitle: string;
  restrictedVersion: number;
  sharedTaskId: string;
};

const noProgress = "R11 浏览器：本周整理了实验资料，暂无关键进展";
const noNextPlan = "R11 浏览器：等待设备维护结束后再制定安排";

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

async function submitReport(page: Page, path: string, text: string, week: string) {
  await summaryInput(page).fill(text);
  await page.getByRole("textbox", { name: "暂无关键进展原因", exact: true }).fill(noProgress);
  await page.getByRole("textbox", { name: "暂无下周安排原因", exact: true }).fill(noNextPlan);

  const response = waitForWrite(page, "POST", `${path}/submit`);
  await page.getByRole("button", { name: "提交周报", exact: true }).click();
  const submitted = await response;
  expect(submitted.status()).toBe(200);
  expect(await submitted.json()).toMatchObject({ state: "submitted", weekStart: week, summary: text });
  await expect(page.getByText("已提交", { exact: true })).toBeVisible();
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
    await author.getByRole("link", { name: "周报", exact: true }).click();
    await expect(author).toHaveURL((url) => url.pathname === "/reports");
    for (const week of [middle, old]) {
      await author.getByRole("button", { name: "上一周", exact: true }).click();
      await expect(author).toHaveURL((url) => url.searchParams.get("weekStart") === week);
    }
    await openListEntry(author, firstPath);
    await competing.goto(researchUrl(firstPath));
    await expect(summaryInput(competing)).toHaveValue("");
    await summaryInput(competing).fill(staleSummary);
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
    await author.reload();
    await expect(summaryInput(author)).toHaveValue(summaries[0]);
  });

  await test.step("提交三份相邻周报，导师从周报名册核对原周", async () => {
    await submitReport(author, firstPath, summaries[0], old);
    for (const [index, week] of [middle, current].entries()) {
      const path = detailPath(data.authorId, week);
      await enterFromList(author, path, week);
      await submitReport(author, path, summaries[index + 1], week);
    }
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
  await expect(admin).toHaveURL((url) => !url.pathname.startsWith("/reports"));
  await expect(admin.getByRole("link", { name: "周报", exact: true })).toHaveCount(0);
  const forbidden = await admin.request.get(researchUrl(`/api${path}`));
  expect(forbidden.status()).toBe(403);
  expect(await forbidden.json()).toMatchObject({ code: "FORBIDDEN" });
});
