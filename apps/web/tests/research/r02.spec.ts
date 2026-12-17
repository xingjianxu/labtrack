import { expect, type Page } from "@playwright/test";
import { researchData, researchUrl, test } from "./fixtures";

type TopicFixture = {
  studentId: string;
  studentName: string;
  thesisTopicId: string;
  initialTitle: string;
  otherId: string;
};

type Topic = { id: string; title: string; state: string; ownerId: string; mainFor: string | null; version: number };

const nav = (page: Page) => page.getByRole("navigation", { name: "主导航" });
const topicLink = (page: Page, title: string) => page.getByRole("link", { name: title, exact: true });
const mainLink = (page: Page) => page.getByRole("link", { name: "查看主课题", exact: true });

async function openTopics(page: Page) {
  await page.goto(researchUrl("/"));
  await nav(page).getByText("研究课题", { exact: true }).click();
  await expect(page).toHaveURL((url) => url.pathname === "/topics");
}

async function topicTitle(page: Page, title: string) {
  await expect(page.getByRole("heading", { name: title, exact: true })).toBeVisible();
}

async function submitThesis(page: Page, studentId: string, title: string) {
  await page.goto(researchUrl("/profile"));
  await page.getByRole("textbox", { name: "新题目", exact: true }).fill(title);
  const sent = page.waitForResponse((response) => response.request().method() === "POST"
    && new URL(response.url()).pathname === `/api/people/${studentId}/thesis-requests`);
  await page.getByRole("button", { name: "提交题目申请", exact: true }).click();
  expect((await sent).status()).toBe(201);
}

async function decideThesis(page: Page, studentId: string, title: string, outcome: "批准题目" | "驳回题目", adoption?: string) {
  await page.goto(researchUrl(`/people/${studentId}`));
  await expect(page.getByText(title, { exact: true }).first()).toBeVisible();
  if (adoption) await selectMainTopic(page, adoption);
  expect((await sendThesisDecision(page, studentId, outcome)).status()).toBe(200);
  await expect(page.getByRole("button", { name: outcome, exact: true })).toHaveCount(0);
}

const mainTopicChoice = (page: Page) => page.getByRole("combobox", { name: "承接主课题", exact: true });

async function selectMainTopic(page: Page, title: string) {
  await mainTopicChoice(page).click();
  await page.getByRole("option", { name: title, exact: true }).click();
}

async function sendThesisDecision(page: Page, studentId: string, outcome: "批准题目" | "驳回题目") {
  const sent = page.waitForResponse((response) => response.request().method() === "POST"
    && response.url().includes(`/api/people/${studentId}/thesis-requests/`) && response.url().endsWith("/decision"));
  await page.getByRole("button", { name: outcome, exact: true }).click();
  return sent;
}

async function createTopic(page: Page, title: string, owner?: string): Promise<Topic> {
  await openTopics(page);
  const command = owner ? "新建课题" : "提出课题";
  await page.getByRole("button", { name: command, exact: true }).click();
  const form = page.getByRole("dialog", { name: command, exact: true });
  if (owner) {
    await form.getByRole("combobox", { name: "负责人", exact: true }).click();
    await page.getByRole("option", { name: owner, exact: true }).click();
  }
  await form.getByRole("textbox", { name: "课题名称", exact: true }).fill(title);
  const sent = page.waitForResponse((response) => response.request().method() === "POST"
    && new URL(response.url()).pathname === "/api/topics");
  await form.getByRole("button", { name: owner ? "创建课题" : "提交提议", exact: true }).click();
  const response = await sent;
  expect(response.status()).toBe(201);
  await expect(form).toBeHidden();
  return response.json();
}

async function decideTopic(page: Page, topic: Topic, action: "确认开展" | "不采纳" | "终止课题", note: string) {
  await page.goto(researchUrl(`/topics/${topic.id}`));
  await topicTitle(page, topic.title);
  await page.getByRole("button", { name: action, exact: true }).click();
  const dialog = page.getByRole("dialog", { name: action, exact: true });
  await dialog.getByRole("textbox", { name: /意见/ }).fill(note);
  const sent = page.waitForResponse((response) => response.request().method() === "POST"
    && new URL(response.url()).pathname === `/api/topics/${topic.id}/decision`);
  await dialog.getByRole("button", { name: action, exact: true }).click();
  const response = await sent;
  expect(response.status()).toBe(200);
  await expect(dialog).toBeHidden();
  await expect(page.getByText(note, { exact: true })).toBeVisible();
  return await response.json() as Topic;
}

test("生效题目在待审与驳回时保持原名，批准后沿用主课题链接，并可选择其他课题承接", async ({ researchPage }) => {
  test.setTimeout(45_000);
  const data = researchData<TopicFixture>();
  const student = await researchPage("browser_student");
  const advisor = await researchPage("advisor");
  const oldPath = `/topics/${data.thesisTopicId}`;

  await student.goto(researchUrl("/profile"));
  await expect(mainLink(student)).toHaveAttribute("href", oldPath);
  await mainLink(student).click();
  await expect(student).toHaveURL(researchUrl(oldPath));
  await topicTitle(student, data.initialTitle);
  await student.getByRole("link", { name: "查看学位论文", exact: true }).click();
  await expect(student).toHaveURL(researchUrl("/profile#thesis"));
  await expect(mainLink(student)).toHaveAttribute("href", oldPath);
  await expect(student.locator("#thesis")).toBeVisible();

  await advisor.goto(researchUrl(oldPath));
  const advisorThesisLink = advisor.getByRole("link", { name: "查看学位论文", exact: true });
  await expect(advisorThesisLink).toHaveAttribute("href", `/people/${data.studentId}#thesis`);
  await advisorThesisLink.click();
  await expect(advisor).toHaveURL(researchUrl(`/people/${data.studentId}#thesis`));
  await expect(advisor.locator("#thesis")).toBeVisible();
  await expect(mainLink(advisor)).toHaveAttribute("href", oldPath);

  const rejected = "被驳回的光谱测量题目";
  await submitThesis(student, data.studentId, rejected);
  await openTopics(student);
  await expect(topicLink(student, rejected)).toHaveCount(0);
  await expect(topicLink(student, data.initialTitle)).toHaveAttribute("href", oldPath);
  await decideThesis(advisor, data.studentId, rejected, "驳回题目");
  await student.goto(researchUrl(oldPath));
  await topicTitle(student, data.initialTitle);

  const approved = "获批的光谱测量题目";
  await submitThesis(student, data.studentId, approved);
  await decideThesis(advisor, data.studentId, approved, "批准题目");
  await openTopics(student);
  await expect(topicLink(student, approved)).toHaveAttribute("href", oldPath);
  await topicLink(student, approved).click();
  await topicTitle(student, approved);

  const oldUrl = student.url();
  const other = await researchPage("other");
  const denied = other.waitForResponse((response) => new URL(response.url()).pathname === `/api${oldPath}`);
  await other.goto(oldUrl);
  expect((await denied).status()).toBe(404);
  await expect(other.getByRole("alert")).toBeVisible();
  await expect(other.getByText(approved, { exact: true })).toHaveCount(0);

  const candidate = await createTopic(advisor, "拟承接的光谱标定课题", data.studentName);
  expect(candidate).toMatchObject({ ownerId: data.studentId, state: "active", mainFor: null });
  const replacement = "光谱标定的新生效题目";
  await submitThesis(student, data.studentId, replacement);
  await decideThesis(advisor, data.studentId, replacement, "批准题目", candidate.title);
  await student.goto(researchUrl("/profile"));
  await expect(mainLink(student)).toHaveAttribute("href", `/topics/${candidate.id}`);
  await mainLink(student).click();
  await topicTitle(student, replacement);
  await student.goto(oldUrl);
  await topicTitle(student, approved);
});

test("未定题学生可提出课题，导师从详情确认或拒绝，学生自批被拒绝", async ({ researchPage }) => {
  const data = researchData<TopicFixture>();
  const student = await researchPage("other");
  const advisor = await researchPage("advisor");
  await student.goto(researchUrl("/profile"));
  await expect(student.getByText("尚未录入", { exact: true })).toBeVisible();

  const accepted = await createTopic(student, "待确认的样品成像课题");
  expect(accepted).toMatchObject({ ownerId: data.otherId, state: "proposed", mainFor: null });
  await student.goto(researchUrl(`/topics/${accepted.id}`));
  await topicTitle(student, accepted.title);
  await expect(student.getByRole("button", { name: "确认开展", exact: true })).toHaveCount(0);
  const denied = await student.request.post(researchUrl(`/api/topics/${accepted.id}/decision`), {
    headers: { Origin: new URL(researchUrl("/")).origin },
    data: { version: accepted.version, action: "approve" },
  });
  expect(denied.status()).toBe(403);
  expect(await denied.json()).toMatchObject({ code: "FORBIDDEN" });
  expect((await decideTopic(advisor, accepted, "确认开展", "已有可用样品")).state).toBe("active");

  const rejected = await createTopic(student, "条件不足的样品成像课题");
  expect((await decideTopic(advisor, rejected, "不采纳", "需要更合适的仪器")).state).toBe("rejected");
});

test("导师可从题目卡中的可见标签区分同名承接课题", async ({ researchPage }) => {
  const data = researchData<TopicFixture>();
  const advisor = await researchPage("advisor");
  const title = "两条同名的光谱处理课题";
  const first = await createTopic(advisor, title, data.studentName);
  const second = await createTopic(advisor, title, data.studentName);
  expect(first.id).not.toBe(second.id);

  await advisor.goto(researchUrl(`/people/${data.studentId}`));
  await mainTopicChoice(advisor).click();
  const matching = advisor.getByRole("option", { name: new RegExp(title) });
  await expect(matching).toHaveCount(2);
  const labels = (await matching.allTextContents()).map((label) => label.trim());
  expect(new Set(labels).size).toBe(2);
});

test("另一导师终止已选承接课题后，题目卡刷新选项并保留待审批请求", async ({ researchPage }) => {
  test.setTimeout(45_000);
  const data = researchData<TopicFixture>();
  const advisor = await researchPage("advisor");
  const peer = await researchPage("peer");
  const student = await researchPage("browser_student");
  const stale = await createTopic(advisor, "即将终止的承接课题", data.studentName);
  const eligible = await createTopic(advisor, "仍可承接的备用课题", data.studentName);
  const pending = "重新选定承接课题的论文题目";
  await submitThesis(student, data.studentId, pending);
  await advisor.goto(researchUrl(`/people/${data.studentId}`));
  await selectMainTopic(advisor, stale.title);

  const recordUrl = researchUrl(`/api/people/${data.studentId}/thesis`);
  const before = await (await advisor.request.get(recordUrl)).json();
  expect(before.history[0]).toMatchObject({ proposedTitle: pending, outcome: "pending" });
  expect((await decideTopic(peer, stale, "终止课题", "其他导师确认该方向不再开展")).state).toBe("terminated");

  const rejection = await sendThesisDecision(advisor, data.studentId, "批准题目");
  expect(rejection.status()).toBe(422);
  const error = await rejection.json();
  expect(error.code).toBe("TOPIC_MAIN_INELIGIBLE");
  await expect(advisor.getByRole("alert")).toContainText(error.message);
  const after = await (await advisor.request.get(recordUrl)).json();
  expect(after).toMatchObject({ currentTitle: before.currentTitle, version: before.version });
  expect(after.history[0]).toMatchObject({ id: before.history[0].id, outcome: "pending" });

  await mainTopicChoice(advisor).click();
  const eligibleOption = advisor.getByRole("option", { name: eligible.title, exact: true });
  await expect(eligibleOption).toBeVisible();
  await expect(advisor.getByRole("option", { name: stale.title, exact: true })).toHaveCount(0);
  await eligibleOption.click();
  const success = await sendThesisDecision(advisor, data.studentId, "批准题目");
  expect(success.status()).toBe(200);
  expect(await success.json()).toMatchObject({ currentTitle: pending, mainTopicId: eligible.id });
  await expect(mainLink(advisor)).toHaveAttribute("href", `/topics/${eligible.id}`);
});
