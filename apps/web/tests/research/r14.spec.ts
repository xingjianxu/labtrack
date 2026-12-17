import { expect, type Page } from "@playwright/test";
import { researchData, researchUrl, test } from "./fixtures";

type RecordRef = { id: string; title: string };
type PrivateFile = { path: string; filename: string };
type Fixture = {
  topic: RecordRef;
  privateTopic: RecordRef;
  paper: RecordRef;
  draft: RecordRef;
  privateProject: RecordRef;
  visibleProject: RecordRef;
  files: PrivateFile[];
  collaboratorId: string;
  authorNames: string[];
};

const navigation = (page: Page) => page.getByRole("navigation", { name: "主导航" });
const results = (page: Page) => page.getByRole("region", { name: "关联成果", exact: true });
const topics = (page: Page) => page.getByRole("region", { name: "关联课题", exact: true });
const topicPath = (record: RecordRef) => `/topics/${record.id}`;
const paperPath = (record: RecordRef) => `/publications/${record.id}`;
const projectPath = (record: RecordRef) => `/projects/${record.id}`;

function waitForApi(page: Page, method: string, pathname: string, filters?: Record<string, string>) {
  return page.waitForResponse((response) => {
    const url = new URL(response.url());
    return response.request().method() === method && url.pathname === `/api${pathname}`
      && Object.entries(filters ?? {}).every(([key, value]) => url.searchParams.get(key) === value);
  });
}

async function openFromTopics(page: Page, topic: RecordRef) {
  await navigation(page).getByText("研究课题", { exact: true }).click();
  await page.getByRole("link", { name: topic.title, exact: true }).click();
  await expect(page).toHaveURL(researchUrl(topicPath(topic)));
  await expect(page.getByRole("heading", { name: topic.title, exact: true })).toBeVisible();
}

async function expectStudentResults(page: Page, data: Fixture, withPaper: boolean) {
  const card = results(page);
  await expect(card.getByRole("link", { name: data.visibleProject.title, exact: true }))
    .toHaveAttribute("href", projectPath(data.visibleProject));
  if (withPaper) {
    await expect(card.getByRole("link", { name: data.paper.title, exact: true }))
      .toHaveAttribute("href", paperPath(data.paper));
  }
  await expect(card.getByRole("link")).toHaveCount(withPaper ? 2 : 1);
  await expect(card.getByRole("button", { name: /关联/ })).toHaveCount(0);
  for (const secret of [data.draft.title, data.privateProject.title, ...data.files.map((file) => file.filename)]) {
    await expect(page.getByText(secret, { exact: true })).toHaveCount(0);
  }
}

async function expectPrivateFile(page: Page, file: PrivateFile) {
  await expect(page.locator(`a[href="${file.path}"]`)).toHaveCount(0);
  const response = await page.request.get(researchUrl(file.path));
  expect(response.status()).toBe(404);
  expect(await response.json()).toMatchObject({ code: "NOT_FOUND" });
  expect(await response.text()).not.toContain(file.filename);
}

async function expectDeniedDetails(page: Page, path: string, title: string) {
  const denied = waitForApi(page, "GET", path);
  await page.goto(researchUrl(path));
  const response = await denied;
  expect(response.status()).toBe(404);
  expect(await response.json()).toMatchObject({ code: "NOT_FOUND" });
  expect(await response.text()).not.toContain(title);
  await expect(page.getByRole("alert")).toBeVisible();
  await expect(page.getByText(title, { exact: true })).toHaveCount(0);
}

async function expectAuthorship(page: Page, data: Fixture) {
  const authors = page.locator("dl > div")
    .filter({ has: page.getByText("作者", { exact: true }) }).locator("dd");
  await expect(authors).toHaveText(`${data.authorNames.join("、")}（通讯作者）`);
}

test("导师在课题内关联和解绑论文，协作学生可双向打开有权成果", async ({ researchPage }) => {
  test.setTimeout(60_000);
  const { mutations: data } = researchData<{ mutations: Fixture }>();
  const path = `${topicPath(data.topic)}/results`;
  const advisor = await researchPage("advisor");
  await advisor.goto(researchUrl("/"));
  await openFromTopics(advisor, data.topic);
  const card = results(advisor);
  await expect(card.getByRole("link")).toHaveCount(3);
  await card.getByRole("button", { name: "关联成果", exact: true }).click();
  const dialog = advisor.getByRole("dialog", { name: "关联成果", exact: true });
  await dialog.getByRole("combobox", { name: "成果", exact: true }).click();
  await advisor.getByRole("option", { name: data.paper.title, exact: true }).click();
  const created = waitForApi(advisor, "POST", path);
  await dialog.getByRole("button", { name: "关联", exact: true }).click();
  const createdResponse = await created;
  expect(createdResponse.status()).toBe(201);
  const association = (await createdResponse.json()) as { id: string };
  expect(association).toEqual({ id: expect.any(String), kind: "publication", recordId: data.paper.id, title: data.paper.title });
  await expect(card.getByRole("link", { name: data.paper.title, exact: true })).toBeVisible();

  const student = await researchPage("other");
  await student.goto(researchUrl("/"));
  const filtered = waitForApi(student, "GET", path);
  await openFromTopics(student, data.topic);
  const filteredResponse = await filtered;
  expect(filteredResponse.status()).toBe(200);
  const visible = await filteredResponse.json();
  expect(visible).toEqual(expect.arrayContaining([
    association,
    { id: expect.any(String), kind: "project", recordId: data.visibleProject.id, title: data.visibleProject.title },
  ]));
  expect(visible).toHaveLength(2);
  await expectStudentResults(student, data, true);

  const paperLink = results(student).getByRole("link", { name: data.paper.title, exact: true });
  const paperResponse = waitForApi(student, "GET", paperPath(data.paper));
  const paperTopics = waitForApi(student, "GET", "/research/result-topics", { kind: "publication", recordId: data.paper.id });
  await paperLink.click();
  await expect(student).toHaveURL(researchUrl(paperPath(data.paper)));
  expect((await paperResponse).status()).toBe(200);
  const priorPaper = await (await paperResponse).json();
  expect((await paperTopics).status()).toBe(200);
  expect(await (await paperTopics).json()).toEqual([data.topic]);
  await expect(topics(student).getByRole("link")).toHaveCount(1);
  await expect(student.getByText(data.privateTopic.title, { exact: true })).toHaveCount(0);
  await expectAuthorship(student, data);
  await topics(student).getByRole("link", { name: data.topic.title, exact: true }).click();
  await expectStudentResults(student, data, true);

  const projectLink = results(student).getByRole("link", { name: data.visibleProject.title, exact: true });
  const projectTopics = waitForApi(student, "GET", "/research/result-topics", { kind: "project", recordId: data.visibleProject.id });
  await projectLink.click();
  await expect(student).toHaveURL(researchUrl(projectPath(data.visibleProject)));
  expect((await projectTopics).status()).toBe(200);
  expect(await (await projectTopics).json()).toEqual([data.topic]);
  await expect(student.getByRole("region", { name: "归档材料", exact: true })).toHaveCount(0);
  await expectPrivateFile(student, data.files[2]);
  await topics(student).getByRole("link", { name: data.topic.title, exact: true }).click();
  await expectStudentResults(student, data, true);

  const writeDenied = await student.request.delete(researchUrl(`/api${path}/${association.id}`), {
    headers: { Origin: new URL(researchUrl("/")).origin },
  });
  expect(writeDenied.status()).toBe(403);
  expect(await writeDenied.json()).toMatchObject({ code: "FORBIDDEN" });

  await card.getByRole("button", { name: `解除关联 ${data.paper.title}`, exact: true }).click();
  const removed = waitForApi(advisor, "DELETE", `${path}/${association.id}`);
  await advisor.getByRole("button", { name: "确认解除", exact: true }).click();
  expect((await removed).status()).toBe(204);
  await expect(card.getByRole("link", { name: data.paper.title, exact: true })).toHaveCount(0);
  await student.reload();
  await expectStudentResults(student, data, false);

  const reloadedPaper = waitForApi(student, "GET", paperPath(data.paper));
  const unlinkedTopics = waitForApi(student, "GET", "/research/result-topics", { kind: "publication", recordId: data.paper.id });
  await student.goto(researchUrl(paperPath(data.paper)));
  expect((await reloadedPaper).status()).toBe(200);
  expect(await (await reloadedPaper).json()).toEqual(priorPaper);
  expect((await unlinkedTopics).status()).toBe(200);
  expect(await (await unlinkedTopics).json()).toEqual([]);
  await expect(student.getByRole("heading", { name: data.paper.title, exact: true })).toBeVisible();
  await expectAuthorship(student, data);
  await expect(topics(student).getByRole("link")).toHaveCount(0);
});

test("切换为协作学生后旧草稿、项目和文件链接失权，退出切换后可读，学生可删除自己已关联的草稿", async ({ researchPage }) => {
  test.setTimeout(60_000);
  const { switching: data } = researchData<{ switching: Fixture }>();
  const peer = await researchPage("peer");
  await peer.goto(researchUrl(topicPath(data.topic)));
  const draftLink = results(peer).getByRole("link", { name: data.draft.title, exact: true });
  await expect(draftLink).toHaveAttribute("href", paperPath(data.draft));
  await expect(results(peer).getByRole("link", { name: data.privateProject.title, exact: true }))
    .toHaveAttribute("href", projectPath(data.privateProject));

  await navigation(peer).getByText("用户管理", { exact: true }).click();
  const account = peer.getByRole("row").filter({ has: peer.locator(`a[href="/people/${data.collaboratorId}"]`) });
  await account.getByRole("button", { name: "账号管理" }).hover();
  await peer.getByRole("menuitem", { name: "切换至此身份" }).click();
  await expect(peer.getByRole("button", { name: "退出切换" })).toBeVisible();
  await openFromTopics(peer, data.topic);
  await expectStudentResults(peer, data, false);
  await expectDeniedDetails(peer, paperPath(data.draft), data.draft.title);
  await expectDeniedDetails(peer, projectPath(data.privateProject), data.privateProject.title);
  for (const file of data.files) await expectPrivateFile(peer, file);

  await peer.getByRole("button", { name: "退出切换" }).click();
  await expect(peer.getByRole("button", { name: "退出切换" })).toHaveCount(0);
  await openFromTopics(peer, data.topic);
  await expect(draftLink).toBeVisible();
  await draftLink.click();
  await expect(peer.getByRole("heading", { name: data.draft.title, exact: true })).toBeVisible();
  await expect(peer.getByRole("link", { name: data.files[0].filename, exact: true }))
    .toHaveAttribute("href", data.files[0].path);
  const restoredFile = await peer.request.get(researchUrl(data.files[0].path));
  expect(restoredFile.status()).toBe(200);
  expect(restoredFile.headers()["content-type"]).toBe("application/pdf");

  const owner = await researchPage("student");
  await owner.goto(researchUrl(topicPath(data.topic)));
  await results(owner).getByRole("link", { name: data.draft.title, exact: true }).click();
  await expect(owner).toHaveURL(researchUrl(paperPath(data.draft)));
  await owner.getByRole("button", { name: "删除草稿", exact: true }).click();
  const deleted = waitForApi(owner, "DELETE", paperPath(data.draft));
  await owner.getByRole("button", { name: "确定", exact: true }).click();
  expect((await deleted).status()).toBe(204);

  await peer.goto(researchUrl(topicPath(data.topic)));
  await expect(results(peer).getByRole("link", { name: data.privateProject.title, exact: true })).toBeVisible();
  await expect(draftLink).toHaveCount(0);
  await expectDeniedDetails(peer, paperPath(data.draft), data.draft.title);
  await expectPrivateFile(peer, data.files[0]);
});

test("课题中同名论文与项目可区分，解除项目关联后保留论文关联", async ({ researchPage }) => {
  const { sameTitle: data } = researchData<{
    sameTitle: { topic: RecordRef; paper: RecordRef; project: RecordRef; projectLinkId: string };
  }>();
  const advisor = await researchPage("advisor");
  await advisor.goto(researchUrl(topicPath(data.topic)));
  const card = results(advisor);
  await expect(card.getByRole("link")).toHaveCount(2);
  const paperLabel = `${data.paper.title}（论文）`;
  const projectLabel = `${data.project.title}（项目）`;
  const paper = card.getByRole("link", { name: paperLabel, exact: true });
  const project = card.getByRole("link", { name: projectLabel, exact: true });
  await expect(paper).toHaveAttribute("href", paperPath(data.paper));
  await expect(project).toHaveAttribute("href", projectPath(data.project));

  await card.getByRole("button", { name: `解除关联 ${projectLabel}`, exact: true }).click();
  await expect(advisor.getByText(`解除与「${projectLabel}」的关联？`, { exact: true })).toBeVisible();
  const removed = waitForApi(advisor, "DELETE", `${topicPath(data.topic)}/results/${data.projectLinkId}`);
  await advisor.getByRole("button", { name: "确认解除", exact: true }).click();
  expect((await removed).status()).toBe(204);
  const retained = card.getByRole("link", { name: data.paper.title, exact: true });
  await expect(retained).toHaveAttribute("href", paperPath(data.paper));
  await expect(card.getByRole("link")).toHaveCount(1);
  await retained.click();
  await expect(topics(advisor).getByRole("link", { name: data.topic.title, exact: true }))
    .toHaveAttribute("href", topicPath(data.topic));

  const projectTopics = waitForApi(advisor, "GET", "/research/result-topics", { kind: "project", recordId: data.project.id });
  await advisor.goto(researchUrl(projectPath(data.project)));
  await expect(advisor.getByRole("heading", { name: data.project.title, exact: true })).toBeVisible();
  expect((await projectTopics).status()).toBe(200);
  expect(await (await projectTopics).json()).toEqual([]);
  await expect(topics(advisor).getByText("暂无关联课题", { exact: true })).toBeVisible();
});
