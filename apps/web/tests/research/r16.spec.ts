import { expect, type Page } from "@playwright/test";
import { researchData, researchUrl, test } from "./fixtures";

type Presentation = { presentationId: string; meetingId: string; date: string };

type Fixture = Presentation & {
  title: string;
  body: string;
  minutes: string;
  question: string;
  answer: string;
  previous: Presentation;
  literature: Presentation;
  oldTask: string;
  pausedTask: string;
  published: string;
  unpublished: string;
  request: string;
  plan: string;
  note: string;
  filterWeek: string;
  earlierWeek: string;
  laterProgress: string;
};

function recapEntry(page: Page) {
  return page.getByRole("link", { name: "会前回顾", exact: true })
    .or(page.getByRole("button", { name: "会前回顾", exact: true }));
}

async function openAgenda(page: Page, data: Fixture) {
  await page.goto(researchUrl(`/meetings/${data.meetingId}`));
  await expect(page.getByRole("heading", { name: data.title, exact: true })).toBeVisible();
  await expect(page.getByText(data.minutes, { exact: true })).toBeVisible();
}

async function changeStart(page: Page, data: Fixture, date: string) {
  const recap = page.getByRole("region", { name: "会前回顾", exact: true });
  const start = recap.getByLabel("开始日期", { exact: true });
  await start.fill(date);
  const refreshed = page.waitForResponse((response) => {
    const url = new URL(response.url());
    return url.pathname === `/api/presentations/${data.presentationId}/research-recap`
      && url.searchParams.get("from") === date;
  });
  await recap.getByRole("button", { name: "应用", exact: true }).click();
  expect((await refreshed).status()).toBe(200);
}

test("只有本人和导师能从议程打开私人回顾，选中的结论单独确认公开", async ({ researchPage }) => {
  const data = researchData<Fixture>();
  const student = await researchPage("student");
  const advisor = await researchPage("advisor");
  const attendee = await researchPage("other");
  const presentation = `/presentations/${data.presentationId}`;
  const excerptUrl = `${presentation}/research-recap/excerpts`;

  await openAgenda(attendee, data);
  await expect(recapEntry(attendee)).toHaveCount(0);
  await attendee.getByRole("button", { name: "查看材料", exact: true }).click();
  await expect(attendee).toHaveURL(researchUrl(presentation));
  await expect(attendee.getByText(data.body + "。", { exact: true })).toBeVisible();
  await expect(attendee.getByText(data.question, { exact: true })).toBeVisible();
  await expect(attendee.getByText(data.answer, { exact: true })).toBeVisible();
  await expect(attendee.getByText(data.published, { exact: true })).toBeVisible();
  await expect(attendee.getByText("会前回顾", { exact: true })).toHaveCount(0);
  const response = await attendee.request.get(researchUrl(`/api${presentation}/research-recap`));
  expect(response.status()).toBe(403);
  expect(await response.text()).not.toContain(data.request);
  for (const privateText of [data.unpublished, data.laterProgress, data.request, data.plan, data.note]) {
    await expect(attendee.getByText(privateText, { exact: true })).toHaveCount(0);
  }

  await openAgenda(advisor, data);
  await recapEntry(advisor).click();
  await expect(advisor.getByText(data.request, { exact: true })).toBeVisible();
  await expect(advisor.getByText(data.plan, { exact: true })).toBeVisible();
  await expect(advisor.getByText(data.unpublished, { exact: true })).toBeVisible();
  await expect(advisor.getByRole("button", { name: "预览公开摘录", exact: true })).toHaveCount(0);

  await openAgenda(student, data);
  await recapEntry(student).click();
  const recap = student.getByRole("region", { name: "会前回顾", exact: true });
  await expect(recap.getByRole("link", { name: data.oldTask, exact: true })).toBeVisible();
  await expect(recap.getByRole("link", { name: data.pausedTask, exact: true })).toBeVisible();
  await expect(recap.getByRole("link", { name: data.request, exact: true })).toBeVisible();
  await expect(student.getByText(data.note, { exact: true })).toHaveCount(0);
  await expect(recap.getByRole("link", { name: "上次有效工作汇报" }))
    .toHaveAttribute("href", `/presentations/${data.previous.presentationId}`);

  await changeStart(student, data, data.filterWeek);
  await expect(recap.getByRole("checkbox", { name: data.unpublished, exact: true })).toHaveCount(0);
  await expect(recap.getByRole("link", { name: data.oldTask, exact: true })).toBeVisible();
  await changeStart(student, data, data.earlierWeek);

  await recap.getByRole("checkbox", { name: data.unpublished, exact: true }).check();
  const previewButton = recap.getByRole("button", { name: "预览公开摘录", exact: true });
  await previewButton.click();
  const dialog = student.getByRole("dialog", { name: "预览公开摘录", exact: true });
  await expect(dialog.getByText(data.unpublished, { exact: true })).toBeVisible();
  for (const privateText of [data.laterProgress, data.request, data.plan, data.note]) {
    await expect(dialog.getByText(privateText, { exact: true })).toHaveCount(0);
  }
  await attendee.reload();
  await expect(attendee.getByText(data.question, { exact: true })).toBeVisible();
  await expect(attendee.getByText(data.unpublished, { exact: true })).toHaveCount(0);

  await dialog.getByRole("button", { name: "取消", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await attendee.reload();
  await expect(attendee.getByText(data.question, { exact: true })).toBeVisible();
  await expect(attendee.getByText(data.unpublished, { exact: true })).toHaveCount(0);

  await previewButton.click();
  await expect(dialog.getByText(data.unpublished, { exact: true })).toBeVisible();
  const published = student.waitForResponse((result) =>
    new URL(result.url()).pathname === `/api${excerptUrl}` && result.request().method() === "POST"
  );
  await dialog.getByRole("button", { name: "确认发布", exact: true }).click();
  expect((await published).status()).toBe(201);
  await expect(dialog).toHaveCount(0);
  await expect(student.getByText("4 / 5 分", { exact: true })).toBeVisible();
  await attendee.reload();
  await expect(attendee.getByText(data.unpublished, { exact: true })).toBeVisible();
  await expect(attendee.getByText(data.question, { exact: true })).toBeVisible();
  await expect(attendee.getByText(data.answer, { exact: true })).toBeVisible();
  for (const privateText of [data.laterProgress, data.request, data.plan, data.note]) {
    await expect(attendee.getByText(privateText, { exact: true })).toHaveCount(0);
  }
});

test("文献汇报仍在汇报统计并保留原评分", async ({ researchPage }) => {
  const { literature } = researchData<Fixture>();
  const student = await researchPage("student");
  await student.goto(researchUrl("/meeting-stats"));
  await student.getByRole("link", { name: `${literature.date} · 文献汇报 · 5分`, exact: true }).click();
  await expect(student).toHaveURL(researchUrl(`/presentations/${literature.presentationId}`));
  await expect(student.getByText("5 / 5 分", { exact: true })).toBeVisible();
  await expect(student.getByText("会前回顾", { exact: true })).toHaveCount(0);
});
