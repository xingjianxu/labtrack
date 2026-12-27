import { expect, test } from "@playwright/test";

test.use({ launchOptions: { executablePath: process.env.LABTRACK_CHROMIUM } });

test("团队 Wiki 采用无内边距 SplitterLayout 左右分栏，默认打开首篇并支持目录联动、拖拽、折叠、搜索与窄屏适配", async ({
  context,
  page,
}) => {
  const origin = process.env.LABTRACK_PUBLIC_URL!;
  const bodyText = "请严格遵循光谱仪校准步骤与日常维护要求。";
  const documentFont = 'Inter, -apple-system, BlinkMacSystemFont, "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif';
  await page.setViewportSize({ width: 1280, height: 800 });
  await context.addCookies([
    {
      name: "labtrack_session",
      value: process.env.LABTRACK_BROWSER_SESSION!,
      url: origin,
    },
  ]);

  // 1. 非 Wiki 页面保持默认内边距
  await test.step("1. 非 Wiki 页面保持默认内边距", async () => {
    await page.goto(new URL("/students", origin).href);
    const content = page.locator(".mt-layout-content");
    await expect(content).toBeVisible();
    const peoplePadding = await content.evaluate((el) => {
      const s = getComputedStyle(el);
      return [s.paddingTop, s.paddingRight, s.paddingBottom, s.paddingLeft];
    });
    expect(peoplePadding.every((v) => v !== "0px")).toBe(true);
  });

  const content = page.locator(".mt-layout-content");
  const splitter = page.locator(".lt-wiki-splitter");
  const separator = splitter.locator("> .mt-splitter-separator");
  const trail = page.getByRole("navigation", { name: "面包屑导航" });
  const sidebar = page.locator(".lt-wiki-sidebar");
  const sidebarHeader = sidebar.locator("> .mt-scroll-layout-header");
  const sidebarFooter = sidebar.locator("> .mt-scroll-layout-footer");
  const archiveFilter = sidebarFooter.getByRole("checkbox", { name: "显示已归档页面" });
  const tree = page.getByRole("tree", { name: "团队 Wiki 目录" });
  const header = page.locator(".lt-app-header");
  const toolbar = header.getByRole("group", { name: "Wiki 页面操作" });
  const draftTag = toolbar.locator(
    '.mt-tag[data-tone="warning"][data-variant="outlined"][data-size="sm"]',
  );
  const edit = toolbar.getByRole("button", { name: "编辑", exact: true });
  const exitEdit = toolbar.getByRole("button", { name: "退出编辑", exact: true });
  const saveDraft = toolbar.getByRole("button", { name: "保存草稿", exact: true });
  const publish = toolbar.getByRole("button", { name: "发布", exact: true });
  const more = toolbar.getByRole("button", { name: "更多页面操作" });
  const account = header.getByRole("button", { name: "管理员", exact: true });
  const wikiAction = (name: string) => page.getByRole("menuitem", { name, exact: true });
  const editorFrame = page.locator(".lt-wiki-main .mt-block-editor");

  // 2. 进入空目录的团队 Wiki：无内边距 + 默认分隔条 + 横向左右分栏
  await test.step("2. 空目录 Wiki 无内边距与默认分隔条", async () => {
    await page
      .getByRole("navigation", { name: "主导航" })
      .getByText("团队 Wiki", { exact: true })
      .click();
    await expect(page).toHaveURL(new URL("/wiki", origin).href);
    await expect(content).toHaveClass(/lt-app-content--flush/);

    const wikiPadding = await content.evaluate((el) => {
      const s = getComputedStyle(el);
      return [s.paddingTop, s.paddingRight, s.paddingBottom, s.paddingLeft];
    });
    expect(wikiPadding).toEqual(["0px", "0px", "0px", "0px"]);

    await expect(sidebarHeader).toHaveCSS("border-bottom-width", "1px");
    await expect(sidebarFooter).toHaveCSS("border-top-width", "1px");
    await expect(archiveFilter).toBeVisible();
    await expect(archiveFilter).not.toBeChecked();
    await expect(sidebar.getByRole("button", { name: "新建页面", exact: true })).toHaveCount(0);
    const search = sidebar.getByRole("textbox", { name: "搜索 Wiki" });
    await expect(search).toBeVisible();
    const searchWidth = await search.evaluate((el) => {
      const header = el.closest(".mt-scroll-layout-header")!;
      const style = getComputedStyle(header);
      return {
        actual: el.getBoundingClientRect().width,
        available: header.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight),
      };
    });
    expect(searchWidth.actual).toBeCloseTo(searchWidth.available);
    const footerBottom = await sidebarFooter.evaluate((el) =>
      el.getBoundingClientRect().bottom - el.parentElement!.getBoundingClientRect().bottom,
    );
    expect(footerBottom).toBeCloseTo(0);

    await expect(toolbar).toHaveCount(0);
    await expect(splitter).toHaveAttribute("data-orientation", "horizontal");
    await expect(separator).toBeVisible();
    await expect(separator).not.toHaveClass(/mt-splitter-separator-quiet/);
    await expect(separator).not.toHaveClass(/mt-splitter-separator-line/);
    await expect(
      page.locator(".lt-wiki-main").getByText("暂无页面", { exact: true }),
    ).toBeVisible();
  });

  await test.step("Wiki 正文顶部内边距随 mtone 内容区间距变化", async () => {
    const main = page.locator(".lt-wiki-main");
    for (const [width, otherPadding] of [[1280, "32px"], [320, "16px"]] as const) {
      await page.setViewportSize({ width, height: 800 });
      await expect(main).toHaveCSS("padding-top", "12px", { timeout: 1_000 });
      const padding = await main.evaluate((element) => {
        const theme = element.closest<HTMLElement>(".mt-scope")!;
        theme.style.setProperty("--mt-layout-content-padding-block", "20px");
        try {
          const { paddingTop, paddingRight, paddingBottom, paddingLeft } = getComputedStyle(element);
          return [paddingTop, paddingRight, paddingBottom, paddingLeft];
        } finally {
          theme.style.removeProperty("--mt-layout-content-padding-block");
        }
      });
      expect(padding).toEqual(["20px", otherPadding, otherPadding, otherPadding]);
    }
    await page.setViewportSize({ width: 1280, height: 800 });
  });

  const { draftTitleColor, inheritedColor } = await sidebar.evaluate((element) => {
    const probe = document.createElement("span");
    probe.style.color = "color-mix(in srgb, var(--mt-muted) 80%, var(--mt-fg-text))";
    element.append(probe);
    try {
      return {
        draftTitleColor: getComputedStyle(probe).color,
        inheritedColor: getComputedStyle(element).color,
      };
    } finally {
      probe.remove();
    }
  });
  expect(draftTitleColor).not.toBe(inheritedColor);

  let parentUrl = "";
  await test.step("3. 新建父页面并验证目录树选中与面包屑", async () => {
    await page
      .locator(".lt-wiki-main")
      .getByRole("button", { name: "新建页面", exact: true })
      .click();
    const dialog = page.getByRole("dialog");
    await dialog.getByRole("textbox", { name: "标题", exact: true }).fill("仪器使用总则");
    await dialog.getByRole("button", { name: "创建页面", exact: true }).click();

    await expect(page).toHaveURL(/\/wiki\/pages\/[0-9a-f-]{36}$/i);
    parentUrl = page.url();
    await expect(toolbar).toBeVisible();
    await expect(toolbar.getByText("草稿", { exact: true })).toBeVisible();
    await expect(page.locator(".lt-wiki-main").getByText("草稿", { exact: true })).toHaveCount(0);
    await expect(edit).toBeVisible();
    await expect(edit).toHaveClass(/\bmt-btn-ghost\b/);
    await expect(page.locator("html")).toHaveCSS("font-family", documentFont);
    await expect(edit.getByText("编辑", { exact: true })).toHaveCSS("font-family", documentFont);
    await expect(more).toHaveClass(/\bmt-btn-ghost\b/);
    await expect(exitEdit).toHaveCount(0);
    await expect(saveDraft).toHaveCount(0);
    await expect(publish).toHaveCount(0);
    await expect(editorFrame.locator("[contenteditable='true']")).toHaveCount(0);
    await expect(account).toBeVisible();
    await expect(trail).toContainText("团队 Wiki");
    await expect(trail).toContainText("仪器使用总则");

    const draftRow = tree.getByRole("treeitem", { name: "仪器使用总则" });
    await expect(draftRow).toHaveAttribute("aria-selected", "true");
    await expect(draftRow.getByText("仪器使用总则", { exact: true })).toHaveCSS("color", draftTitleColor);
    await expect(draftRow.getByText("草稿", { exact: true })).toHaveCount(0);
    await expect(draftTag).toHaveText("草稿");
  });

  await test.step("4. 进入 /wiki 默认 replace 打开第一篇页面且不破坏后退", async () => {
    await page
      .getByRole("navigation", { name: "主导航" })
      .getByText("学生名册", { exact: true })
      .click();
    await expect(page).toHaveURL(new URL("/students", origin).href);
    await expect(toolbar).toHaveCount(0);
    await page
      .getByRole("navigation", { name: "主导航" })
      .getByText("团队 Wiki", { exact: true })
      .click();
    await expect(page).toHaveURL(parentUrl);
    await page.goBack();
    await expect(page).toHaveURL(new URL("/students", origin).href);
    await expect(toolbar).toHaveCount(0);
    await page.goForward();
    await expect(page).toHaveURL(parentUrl);
    await expect(edit).toBeVisible();
    await edit.click();
    await expect(page).toHaveURL(parentUrl + "/edit");
    await expect(saveDraft).toBeVisible();
    await expect(publish).toBeVisible();
    await expect(saveDraft).toHaveClass(/\bmt-btn-ghost\b/);
    await expect(saveDraft.getByText("保存草稿", { exact: true })).toHaveCSS("font-family", documentFont);
    await expect(publish).toHaveClass(/\bmt-btn-ghost\b/);
    await expect(exitEdit).toHaveClass(/\bmt-btn-ghost\b/);
    await expect(more).toHaveClass(/\bmt-btn-ghost\b/);
    await expect(edit).toHaveCount(0);
    await page.setViewportSize({ width: 320, height: 800 });
    await expect(draftTag).toBeInViewport({ ratio: 1 });
    await expect(saveDraft).toBeInViewport({ ratio: 1 });
    await expect(publish).toBeInViewport({ ratio: 1 });
    await page.setViewportSize({ width: 1280, height: 800 });
    await expect(tree.getByRole("treeitem", { name: /仪器使用总则/ })).toHaveAttribute("aria-selected", "true");
    await page.goBack();
    await expect(page).toHaveURL(parentUrl);
    await expect(edit).toBeVisible();
    await expect(editorFrame.locator("[contenteditable='true']")).toHaveCount(0);
    await page.goForward();
    await expect(page).toHaveURL(parentUrl + "/edit");
    await expect(saveDraft).toBeVisible();
    await exitEdit.click();
    await expect(page).toHaveURL(parentUrl);
    await expect(exitEdit).toHaveCount(0);
    await expect(editorFrame.locator("[contenteditable='true']")).toHaveCount(0);
    await expect(tree.getByRole("treeitem", { name: /仪器使用总则/ })).toHaveAttribute("aria-selected", "true");
    await page.goBack();
    await expect(page).toHaveURL(new URL("/students", origin).href);
    await page.goForward();
    await expect(page).toHaveURL(parentUrl);
    await edit.click();
  });

  await test.step("5. 保存草稿（含正文）与发布实时同步左侧树", async () => {
    await page
      .locator(".lt-wiki-main")
      .getByRole("textbox", { name: "标题", exact: true })
      .fill("实验室仪器规程");
    const editor = editorFrame.locator("[contenteditable='true']");
    await editor.click();
    await page.keyboard.type(bodyText);

    const blockActions = editorFrame.getByRole("button", { name: "此块的操作", exact: true });
    await editor.getByText(bodyText, { exact: true }).hover();
    await expect(blockActions).toBeVisible();
    await expect
      .poll(async () => {
        const [frameBox, buttonBox] = await Promise.all([
          editorFrame.boundingBox(),
          blockActions.boundingBox(),
        ]);
        return frameBox && buttonBox ? buttonBox.x - frameBox.x : NaN;
      })
      .toBeCloseTo(8, 0);
    await blockActions.click();
    await expect(page.getByRole("menuitem", { name: "删除块", exact: true })).toBeVisible();
    await page.keyboard.press("Escape");

    await expect(publish).toBeEnabled();
    await page.setViewportSize({ width: 1280, height: 240 });
    const wikiMain = page.locator(".lt-wiki-main");
    await wikiMain.evaluate((panel) => {
      panel.scrollTop = panel.scrollHeight;
    });
    await expect(wikiMain.getByRole("heading", { name: "仪器使用总则" })).not.toBeInViewport();
    await saveDraft.click();
    await expect(page.getByText("草稿已保存")).toBeInViewport();
    const directoryTitle = tree.getByText("实验室仪器规程", { exact: true });
    await expect(directoryTitle).toHaveCSS("color", draftTitleColor);

    await page.setViewportSize({ width: 1280, height: 800 });
    await page.reload();
    await expect(page).toHaveURL(parentUrl + "/edit");
    await expect(editor).toContainText(bodyText);
    await publish.click();
    await expect(page.getByText("页面已发布")).toBeVisible();
    await expect(toolbar.getByText("已发布", { exact: true })).toBeVisible();
    await expect(draftTag).toHaveCount(0);
    await expect(directoryTitle).not.toHaveCSS("color", draftTitleColor);
    await expect(tree.getByText("草稿", { exact: true })).toHaveCount(0);

    await more.click();
    await wikiAction("预览已发布版本").click();
    const preview = page.getByRole("dialog", { name: "已发布版本" });
    await expect(preview).toContainText(bodyText);
    await page.keyboard.press("Escape");
    await expect(preview).toHaveCount(0);

    await more.click();
    await wikiAction("版本历史").click();
    const history = page.getByRole("dialog", { name: "版本历史" });
    await expect(history.getByRole("button", { name: /实验室仪器规程/ }).first()).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(history).toHaveCount(0);
  });

  let childUrl = "";
  await test.step("6. 节点快捷新建子页与直达刷新自动展开祖先", async () => {
    const parentRow = tree.getByRole("treeitem", { name: /实验室仪器规程/ });
    await parentRow.hover();
    await parentRow
      .getByRole("button", { name: "在「实验室仪器规程」下新建子页面" })
      .click();
    const dialog = page.getByRole("dialog");
    await dialog.getByRole("textbox", { name: "标题", exact: true }).fill("激光器安全操作");
    await dialog.getByRole("button", { name: "创建页面", exact: true }).click();
    await expect(page).not.toHaveURL(parentUrl);
    await expect(page).toHaveURL(/\/wiki\/pages\/[0-9a-f-]{36}$/i);
    childUrl = page.url();
    await expect(toolbar).toHaveCount(1);
    await expect(toolbar.getByText("草稿", { exact: true })).toBeVisible();
    await more.click();
    await expect(wikiAction("版本历史")).toBeVisible();
    await expect(wikiAction("预览已发布版本")).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(tree.getByText("激光器安全操作", { exact: true })).toBeVisible();

    await page.reload();
    await expect(tree.getByText("激光器安全操作", { exact: true })).toBeVisible();
    await expect(
      tree.getByRole("treeitem", { name: /激光器安全操作/ }),
    ).toHaveAttribute("aria-selected", "true");
    if (process.env.LABTRACK_SCREENSHOT_DIR) {
      await page.screenshot({
        path: `${process.env.LABTRACK_SCREENSHOT_DIR}/wiki-desktop-split.png`,
      });
    }
  });

  await test.step("目录图标在悬停或键盘聚焦时切换为展开箭头", async () => {
    const parentRow = tree.getByRole("treeitem", { name: /实验室仪器规程/ });
    const childRow = tree.getByRole("treeitem", { name: /激光器安全操作/ });
    const expander = parentRow.locator(".mt-tree-icon-swap");
    const folderIcon = expander.locator(".mt-tree-icon-swap-node");
    const expandIcon = expander.locator(".mt-tree-icon-swap-toggle");
    const search = page.getByRole("textbox", { name: "搜索 Wiki" });

    await search.hover();
    await expect(folderIcon).toHaveCSS("opacity", "1");
    await expect(expandIcon).toHaveCSS("opacity", "0");
    await parentRow.hover();
    await expect(folderIcon).toHaveCSS("opacity", "0");
    await expect(expandIcon).toHaveCSS("opacity", "1");

    await expander.click();
    await expect(parentRow).toHaveAttribute("aria-expanded", "false");
    await expect(childRow).toHaveCount(0);
    await expect(page).toHaveURL(childUrl);
    await expander.click();
    await expect(parentRow).toHaveAttribute("aria-expanded", "true");
    await expect(childRow).toBeVisible();

    await search.hover();
    await parentRow.press("ArrowLeft");
    await expect(parentRow).toHaveAttribute("aria-expanded", "false");
    await expect(expandIcon).toHaveCSS("opacity", "1");
    await parentRow.press("ArrowRight");
    await expect(parentRow).toHaveAttribute("aria-expanded", "true");
    await expect(childRow.locator(".mt-tree-icon svg")).toBeVisible();
    await expect(childRow.locator(".mt-tree-icon-swap")).toHaveCount(0);

    await parentRow.getByText("实验室仪器规程", { exact: true }).click();
    await expect(page).toHaveURL(parentUrl);
    await expect(parentRow).toHaveAttribute("aria-expanded", "true");
    await childRow.getByText("激光器安全操作", { exact: true }).click();
    await expect(page).toHaveURL(childUrl);
  });

  await test.step("7. 正文全文搜索（含摘要）并无刷新切换右侧页面，清空恢复目录树", async () => {
    const searchInput = page.getByRole("textbox", { name: "搜索 Wiki" });
    const searchResults = page.getByRole("list", { name: "Wiki 搜索结果" });
    await tree.getByText("实验室仪器规程", { exact: true }).click();
    await expect(page).toHaveURL(parentUrl);
    await searchInput.fill("激光器安全操作");
    const draftResult = searchResults.getByRole("button", { name: /激光器安全操作/ });
    await expect(draftResult.getByText("激光器安全操作", { exact: true })).toHaveCSS("color", draftTitleColor);
    await expect(draftResult.getByText("草稿", { exact: true })).toHaveCount(0);
    await draftResult.click();
    await expect(page).toHaveURL(childUrl);
    await expect(draftResult).toHaveAttribute("aria-current", "page");

    await searchInput.fill("光谱仪校准步骤");
    await expect(searchResults.getByText("实验室仪器规程", { exact: true })).toBeVisible();
    await expect(searchResults.locator(".lt-wiki-search-snippet")).toContainText(
      "光谱仪校准步骤",
    );
    const result = searchResults.getByRole("button", { name: /实验室仪器规程/ });
    await result.click();
    await expect(page).toHaveURL(parentUrl);
    await edit.click();
    await expect(page).toHaveURL(parentUrl + "/edit");
    const title = page.locator(".lt-wiki-main").getByRole("textbox", { name: "标题", exact: true });
    await title.fill("搜索时的未保存标题");
    await expect(result).toHaveAttribute("aria-current", "page");
    await result.click();
    await expect(title).toHaveValue("搜索时的未保存标题");
    await expect(page).toHaveURL(parentUrl + "/edit");
    await page.evaluate(() => history.back());
    await page.getByRole("alertdialog", { name: "退出编辑？" })
      .getByRole("button", { name: "放弃修改", exact: true }).click();
    await expect(page).toHaveURL(parentUrl);
    await searchInput.fill("");
    await expect(tree).toBeVisible();
  });

  await test.step("8. 拖拽分隔条持久化与键盘 Enter 折叠恢复", async () => {
    const dirPanel = page.locator(".lt-wiki-sidebar");
    const beforeBox = await dirPanel.boundingBox();
    const sepBox = await separator.boundingBox();
    expect(beforeBox).not.toBeNull();
    expect(sepBox).not.toBeNull();

    await page.mouse.move(sepBox!.x + sepBox!.width / 2, sepBox!.y + sepBox!.height / 2);
    await page.mouse.down();
    await page.mouse.move(sepBox!.x + sepBox!.width / 2 + 80, sepBox!.y + sepBox!.height / 2, {
      steps: 6,
    });
    await page.mouse.up();

    const afterDragBox = await dirPanel.boundingBox();
    expect(afterDragBox!.width).toBeGreaterThan(beforeBox!.width + 40);

    await page.reload();
    await expect(dirPanel).toBeVisible();
    const afterReloadBox = await dirPanel.boundingBox();
    expect(Math.abs(afterReloadBox!.width - afterDragBox!.width)).toBeLessThan(12);

    await separator.focus();
    await page.keyboard.press("Enter");
    await expect.poll(async () => (await dirPanel.boundingBox())?.width ?? 999).toBeLessThan(10);
    await page.keyboard.press("Enter");
    await expect.poll(async () => (await dirPanel.boundingBox())?.width ?? 0).toBeGreaterThan(180);
    // The splitter saves the restored layout on the next animation frame.
    await expect.poll(() => page.evaluate(() => {
      const layout = localStorage.getItem("mtone:layout:v1:splitter:labtrack-wiki-splitter");
      return layout === null ? undefined : JSON.parse(layout).panels[0].collapsed;
    })).toBe(false);
  });

  await test.step("8.5 管理员切换学生身份横幅与只读视图", async () => {
    const studentPersonId = process.env.LABTRACK_STUDENT_PERSON_ID;
    if (studentPersonId) {
      await page.goto(new URL(`/people/${studentPersonId}/account`, origin).href);
      await page.getByRole("button", { name: "切换至此身份", exact: true }).click();
      await expect(page.getByText(/正在代办 测试学生/)).toBeVisible();

      await page
        .getByRole("navigation", { name: "主导航" })
        .getByText("团队 Wiki", { exact: true })
        .click();
      await expect(page).toHaveURL(parentUrl);
      await expect(content).toHaveClass(/lt-app-content--flush/);
      await expect(page.locator(".lt-switch-banner")).toBeVisible();
      const bannerPadding = await content.evaluate((el) => {
        const s = getComputedStyle(el);
        return [s.paddingTop, s.paddingRight, s.paddingBottom, s.paddingLeft];
      });
      expect(bannerPadding).toEqual(["0px", "0px", "0px", "0px"]);
      await expect(tree.getByText("实验室仪器规程", { exact: true })).toBeVisible();
      await expect(tree.getByText("激光器安全操作", { exact: true })).toHaveCount(0);
      await expect(sidebarFooter).toHaveCount(0);
      await expect(toolbar).toHaveCount(0);
      await expect(editorFrame).toContainText(bodyText);
      await expect(editorFrame.locator("[contenteditable='true']")).toHaveCount(0);
      if (process.env.LABTRACK_SCREENSHOT_DIR) {
        await page.screenshot({
          path: `${process.env.LABTRACK_SCREENSHOT_DIR}/wiki-impersonation-readonly.png`,
        });
      }

      await page.getByRole("button", { name: "退出切换", exact: true }).click();
      await expect(page.getByText(/正在代办/)).toHaveCount(0);
      await page
        .getByRole("navigation", { name: "主导航" })
        .getByText("团队 Wiki", { exact: true })
        .click();
      await expect(page).toHaveURL(parentUrl);
    }
  });

  await test.step("9. 移动页面、归档、取消归档、删除子页顺延首篇与窄屏保留未保存草稿", async () => {
    await tree.getByText("激光器安全操作", { exact: true }).click();
    await expect(page).toHaveURL(childUrl);
    await expect(
      tree.getByRole("treeitem", { name: /激光器安全操作/ }),
    ).toHaveAttribute("aria-level", "2");

    // 移动子页至顶层并验证左侧目录树即时同步
    await more.click();
    await wikiAction("移动页面").click();
    const moveDialog = page.getByRole("dialog");
    await moveDialog.getByRole("combobox", { name: "父页面" }).click();
    await page.getByRole("option", { name: "顶层", exact: true }).click();
    await moveDialog.getByRole("button", { name: "保存位置", exact: true }).click();
    await expect(page.getByText("目录位置已更新")).toBeVisible();
    await expect(
      tree.getByRole("treeitem", { name: /激光器安全操作/ }),
    ).toHaveAttribute("aria-level", "1");

    await edit.click();
    await expect(page).toHaveURL(childUrl + "/edit");
    await more.click();
    await wikiAction("归档").click();
    await expect(page).toHaveURL(childUrl);
    await expect(page.getByText("页面已归档")).toBeVisible();
    await expect(toolbar.getByText("已归档", { exact: true })).toBeVisible();
    await expect(edit).toHaveCount(0);
    await expect(exitEdit).toHaveCount(0);
    await expect(saveDraft).toHaveCount(0);
    await expect(publish).toHaveCount(0);
    await expect(tree.getByText("激光器安全操作", { exact: true })).toHaveCount(0);

    await archiveFilter.click();
    await expect(tree.getByText("激光器安全操作", { exact: true })).toBeVisible();
    await expect(tree.getByText("已归档", { exact: true })).toBeVisible();
    await page.goto(childUrl + "/edit");
    await expect(page).toHaveURL(childUrl);
    await expect(more).toBeVisible();
    await expect(edit).toHaveCount(0);

    await more.click();
    await wikiAction("取消归档").click();
    await expect(page.getByText("已恢复为草稿")).toBeVisible();
    await expect(draftTag).toHaveText("草稿");
    await expect(tree.getByText("激光器安全操作", { exact: true })).toHaveCSS("color", draftTitleColor);
    await expect(edit).toBeVisible();

    await more.click();
    await wikiAction("删除页面").click();
    await page.getByRole("button", { name: "确认删除", exact: true }).click();
    await expect(page).toHaveURL(parentUrl);
    await expect(tree.getByText("激光器安全操作", { exact: true })).toHaveCount(0);

    // 跨断点缩放至窄屏纵向分栏再恢复桌面时，未保存的草稿标题应保持不丢失
    await edit.click();
    await expect(page).toHaveURL(parentUrl + "/edit");
    const titleInput = page
      .locator(".lt-wiki-main")
      .getByRole("textbox", { name: "标题", exact: true });
    await titleInput.fill("未保存临时修订标题");
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(splitter).toHaveAttribute("data-orientation", "vertical");
    await expect(titleInput).toHaveValue("未保存临时修订标题");
    await page.setViewportSize({ width: 320, height: 800 });
    await expect(saveDraft).toBeInViewport({ ratio: 1 });
    await expect(publish).toBeInViewport({ ratio: 1 });
    await expect(exitEdit).toBeInViewport({ ratio: 1 });
    await expect(publish).toBeEnabled();
    await more.click();
    await expect(wikiAction("移动页面")).toBeDisabled();
    await expect(wikiAction("删除页面")).toBeDisabled();
    await page.keyboard.press("Escape");
    await account.click();
    await expect(page.getByRole("menuitem", { name: "我的资料" })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(trail).toBeVisible();
    const hasHorizontalOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
    );
    expect(hasHorizontalOverflow).toBe(false);
    if (process.env.LABTRACK_SCREENSHOT_DIR) {
      await page.screenshot({
        path: `${process.env.LABTRACK_SCREENSHOT_DIR}/wiki-mobile-vertical.png`,
      });
    }

    await page.setViewportSize({ width: 1280, height: 800 });
    await expect(splitter).toHaveAttribute("data-orientation", "horizontal");
    await expect(titleInput).toHaveValue("未保存临时修订标题");
    await exitEdit.click();
    const exitDialog = page.getByRole("alertdialog", { name: "退出编辑？" });
    await exitDialog.getByRole("button", { name: "继续编辑", exact: true }).click();
    await expect(page).toHaveURL(parentUrl + "/edit");
    await expect(titleInput).toHaveValue("未保存临时修订标题");

    await titleInput.fill("实验室仪器规程");
    await editorFrame.getByText(bodyText, { exact: true }).click();
    await page.keyboard.press("End");
    await page.keyboard.insertText("未保存正文");
    await exitEdit.click();
    await exitDialog.getByRole("button", { name: "放弃修改", exact: true }).click();
    await expect(page).toHaveURL(parentUrl);
    await expect(exitEdit).toHaveCount(0);
    await expect(page.locator(".lt-wiki-main").getByRole("heading", { name: "实验室仪器规程" })).toBeVisible();
    await expect(editorFrame.getByText(bodyText, { exact: true })).toBeVisible();
    await expect(editorFrame).not.toContainText("未保存正文");

    // 独立学生会话直访 /wiki：验证仅见已发布页面且默认打开首篇
    const studentSession = process.env.LABTRACK_STUDENT_SESSION;
    if (studentSession) {
      const studentContext = await context.browser()!.newContext({
        viewport: { width: 1280, height: 800 },
      });
      await studentContext.addCookies([
        { name: "labtrack_session", value: studentSession, url: origin },
      ]);
      const studentPage = await studentContext.newPage();
      await studentPage.goto(new URL("/wiki", origin).href);
      await expect(studentPage).toHaveURL(parentUrl);
      await expect(
        studentPage
          .getByRole("tree", { name: "团队 Wiki 目录" })
          .getByText("实验室仪器规程", { exact: true }),
      ).toBeVisible();
      const studentSidebar = studentPage.locator(".lt-wiki-sidebar");
      await expect(studentSidebar.locator("> .mt-scroll-layout-header")).toHaveCSS("border-bottom-width", "1px");
      await expect(studentSidebar.locator("> .mt-scroll-layout-footer")).toHaveCount(0);
      await expect(
        studentPage.getByRole("group", { name: "Wiki 页面操作" }),
      ).toHaveCount(0);
      await studentPage.goto(parentUrl + "/edit");
      await expect(studentPage).toHaveURL(parentUrl);
      await expect(studentPage.locator(".lt-wiki-main .mt-block-editor")).toContainText(bodyText);
      await expect(studentPage.locator(".lt-wiki-main [contenteditable='true']")).toHaveCount(0);
      await expect(studentPage.getByRole("group", { name: "Wiki 页面操作" })).toHaveCount(0);
      await studentContext.close();
    }

    await more.click();
    await wikiAction("删除页面").click();
    await page.getByRole("button", { name: "确认删除", exact: true }).click();
    await expect(page).toHaveURL(new URL("/wiki", origin).href);
    await expect(toolbar).toHaveCount(0);
    await expect(
      page.locator(".lt-wiki-main").getByText("暂无页面", { exact: true }),
    ).toBeVisible();
  });
});

test("Wiki 保存与直接发布保留编辑器和滚动位置", async ({ context, page }) => {
  const origin = new URL(process.env.LABTRACK_PUBLIC_URL!).origin;
  const headers = { Origin: origin };
  await context.addCookies([
    { name: "labtrack_session", value: process.env.LABTRACK_BROWSER_SESSION!, url: origin },
  ]);
  await page.setViewportSize({ width: 1280, height: 600 });
  const created = await page.request.post(origin + "/api/wiki/pages", {
    headers,
    data: { title: "编辑器回归" },
  });
  expect(created.status()).toBe(201);
  const { id, revision } = await created.json();
  const apiPath = origin + "/api/wiki/pages/" + id;
  const seeded = await page.request.put(apiPath + "/draft", {
    headers,
    data: {
      revision,
      title: "历史正文快照",
      blocks: [
        { type: "paragraph", content: "发布前正文" },
        { type: "codeBlock", props: { language: "javascript" }, content: "let stable = true;" },
        ...Array.from({ length: 24 }, (_, index) => ({ type: "paragraph", content: "滚动标记 " + index })),
      ],
    },
  });
  expect(seeded.ok()).toBe(true);

  await page.goto(origin + "/wiki/pages/" + id + "/edit");
  const main = page.locator(".lt-wiki-main");
  const editor = main.locator(".mt-block-editor");
  const code = editor.locator(".mt-block-editor-code-source");
  const title = main.getByRole("textbox", { name: "标题", exact: true });
  const toolbar = page.getByRole("group", { name: "Wiki 页面操作" });
  const exitEdit = toolbar.getByRole("button", { name: "退出编辑", exact: true });
  const save = toolbar.getByRole("button", { name: "保存草稿", exact: true });
  const publish = toolbar.getByRole("button", { name: "发布", exact: true });
  await expect(code).toBeVisible();

  async function checkStableAction(
    action: "draft" | "publish",
    button: typeof save,
    confirmation: string,
  ) {
    const previousEditor = await editor.elementHandle();
    const scroll = await main.evaluate((element) => {
      element.scrollTop = 320;
      return element.scrollTop;
    });
    expect(scroll).toBeGreaterThan(0);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const url = apiPath + "/" + action;
    await page.route(url, async (route) => {
      await gate;
      await route.continue();
    }, { times: 1 });
    const sent = page.waitForRequest(url);
    try {
      await button.click();
      await sent;
      await expect(save).toBeDisabled();
      await expect(publish).toBeDisabled();
      await expect(exitEdit).toBeDisabled();
      await expect(code).toBeVisible({ timeout: 1_000 });
      expect(await main.evaluate((element) => element.scrollTop)).toBe(scroll);
    } finally {
      release();
    }
    await expect(page.getByText(confirmation, { exact: true })).toBeVisible();
    expect(await editor.evaluate((current, previous) => current === previous, previousEditor)).toBe(true);
    expect(await main.evaluate((element) => element.scrollTop)).toBe(scroll);
  }

  await title.fill("仅保存草稿");
  await checkStableAction("draft", save, "草稿已保存");
  await title.fill("直接发布标题");
  await editor.getByText("发布前正文", { exact: true }).click();
  await page.keyboard.press("End");
  await page.keyboard.insertText("，当前修改");
  await expect(publish).toBeEnabled();
  await checkStableAction("publish", publish, "页面已发布");

  const published = await (await page.request.get(apiPath + "?view=published")).json();
  expect(published.snapshot.title).toBe("直接发布标题");
  expect(JSON.stringify(published.snapshot.blocks[0].content)).toContain("，当前修改");

  const latestDraft = await (await page.request.get(apiPath)).json();
  const concurrent = await page.request.put(apiPath + "/draft", {
    headers,
    data: { revision: latestDraft.revision, title: "其他会话的草稿", blocks: published.snapshot.blocks },
  });
  expect(concurrent.ok()).toBe(true);
  await title.fill("冲突时保留此标题");
  await editor.getByText("发布前正文，当前修改", { exact: true }).click();
  await page.keyboard.press("End");
  await page.keyboard.insertText("，冲突时保留");
  await publish.click();
  await expect(page.getByText("记录已更新，请刷新", { exact: true })).toBeVisible();
  await expect(title).toHaveValue("冲突时保留此标题");
  await expect(editor.getByText("发布前正文，当前修改，冲突时保留", { exact: true })).toBeVisible();
  await expect(publish).toBeEnabled();

  await page.reload();
  await page.setViewportSize({ width: 320, height: 800 });
  await expect(toolbar.getByText("已发布", { exact: true })).toBeInViewport({ ratio: 1 });
  await expect(toolbar.getByText("有未发布修订", { exact: true })).toBeInViewport({ ratio: 1 });
  await expect(save).toBeInViewport({ ratio: 1 });
  await expect(publish).toBeInViewport({ ratio: 1 });
  await expect(toolbar.getByRole("button", { name: "更多页面操作" })).toBeInViewport({ ratio: 1 });
  await expect(
    page.locator(".lt-app-header").getByRole("button", { name: "管理员", exact: true }),
  ).toBeInViewport({ ratio: 1 });
  await page.setViewportSize({ width: 1280, height: 600 });
  await toolbar.getByRole("button", { name: "更多页面操作" }).click();
  await page.getByRole("menuitem", { name: "版本历史", exact: true }).click();
  const history = page.getByRole("dialog", { name: "版本历史" });
  await history.getByRole("button", { name: /^历史正文快照 ·/ }).click();
  await history.getByRole("button", { name: "恢复到草稿" }).click();
  await expect(title).toHaveValue("历史正文快照");
  await expect(editor.getByText("发布前正文", { exact: true })).toBeVisible();
  const stillPublished = await (await page.request.get(apiPath + "?view=published")).json();
  expect(stillPublished.snapshot.id).toBe(published.snapshot.id);

  await exitEdit.click();
  await expect(page).toHaveURL(origin + "/wiki/pages/" + id);
  await expect(main.getByRole("heading", { name: "历史正文快照" })).toBeVisible();
  await expect(toolbar.getByText("已发布", { exact: true })).toBeVisible();
  await expect(toolbar.getByText("有未发布修订", { exact: true })).toBeVisible();
  await expect(editor.getByText("发布前正文", { exact: true })).toBeVisible();
  await expect(editor.locator("[contenteditable='true']")).toHaveCount(0);
  await expect(title).toHaveCount(0);
  await expect(save).toHaveCount(0);
  await expect(publish).toHaveCount(0);
});

test("Wiki 面包屑逐级显示可读标题并打开上级页面", async ({ browser, context, page }) => {
  const origin = new URL(process.env.LABTRACK_PUBLIC_URL!).origin;
  const headers = { Origin: origin };
  await context.addCookies([
    { name: "labtrack_session", value: process.env.LABTRACK_BROWSER_SESSION!, url: origin },
  ]);
  const apiPath = (id: string) => `${origin}/api/wiki/pages/${id}`;
  const pagePath = (id: string) => `/wiki/pages/${id}`;
  async function create(title: string, parentId: string | null, publish = true) {
    const created = await page.request.post(origin + "/api/wiki/pages", {
      headers,
      data: { title, parentId },
    });
    expect(created.status()).toBe(201);
    const entry = await created.json() as { id: string; revision: number };
    if (!publish) return entry;
    const published = await page.request.post(apiPath(entry.id) + "/publish", {
      headers,
      data: { revision: entry.revision },
    });
    expect(published.ok()).toBe(true);
    return await published.json() as typeof entry;
  }

  const root = await create("校准手册", null);
  const parent = await create("光学设备", root.id);
  const leaf = await create("偏振检查", parent.id);
  const unpublished = await create("内部草稿", parent.id, false);
  const revision = await page.request.put(apiPath(parent.id) + "/draft", {
    headers,
    data: { revision: parent.revision, title: "待修订光学设备", blocks: [] },
  });
  expect(revision.ok()).toBe(true);
  const trail = page.getByRole("navigation", { name: "面包屑导航" });
  const labels = trail.getByRole("listitem");

  await page.goto(origin + pagePath(leaf.id));
  await expect(labels).toHaveText(["团队 Wiki", "校准手册", "待修订光学设备", "偏振检查"]);
  await expect(trail.getByRole("link", { name: "校准手册" })).toHaveAttribute("href", pagePath(root.id));
  await expect(trail.locator('[aria-current="page"]')).toHaveText("偏振检查");
  const toolbar = page.getByRole("group", { name: "Wiki 页面操作" });
  await toolbar.getByRole("button", { name: "编辑", exact: true }).click();
  await expect(page).toHaveURL(origin + pagePath(leaf.id) + "/edit");
  await page.reload();
  await expect(labels).toHaveText(["团队 Wiki", "校准手册", "待修订光学设备", "偏振检查"]);

  function visibleTitleRatio(item: typeof trail) {
    return item.locator(".mt-breadcrumb-label").evaluate((label) => {
      const text = document.createRange();
      text.selectNodeContents(label);
      const bounds = text.getBoundingClientRect();
      const labelBounds = label.getBoundingClientRect();
      const viewport = (label.closest(".lt-wiki-breadcrumb") ?? label.closest("nav"))!.getBoundingClientRect();
      const header = label.closest(".mt-layout-header-main")!.getBoundingClientRect();
      const left = Math.max(bounds.left, labelBounds.left, viewport.left, header.left);
      const right = Math.min(bounds.right, labelBounds.right, viewport.right, header.right);
      return Math.max(0, right - left) / bounds.width;
    });
  }

  const current = trail.locator('[aria-current="page"]');
  const parentLink = trail.getByRole("link", { name: "待修订光学设备" });
  for (const width of [800, 390, 320]) {
    await page.setViewportSize({ width, height: 800 });
    await expect.poll(() => visibleTitleRatio(current), { message: `当前标题在 ${width}px 可读` }).toBeGreaterThan(0.8);
    await parentLink.focus();
    await expect.poll(() => visibleTitleRatio(parentLink), { message: `父页标题在 ${width}px 可读` }).toBeGreaterThan(0.5);
    await parentLink.blur();
  }
  await parentLink.click({ timeout: 5000 });
  await page.setViewportSize({ width: 1280, height: 800 });
  await expect(page).toHaveURL(origin + pagePath(parent.id));
  await expect(labels).toHaveText(["团队 Wiki", "校准手册", "待修订光学设备"]);
  const renamedRoot = await page.request.put(apiPath(root.id) + "/draft", {
    headers,
    data: { revision: root.revision, title: "校准手册修订", blocks: [] },
  });
  expect(renamedRoot.ok()).toBe(true);
  await page.getByRole("textbox", { name: "搜索 Wiki" }).fill("偏振检查");
  await page.getByRole("list", { name: "Wiki 搜索结果" }).getByRole("button", { name: "偏振检查" }).click();
  await expect(labels).toHaveText(["团队 Wiki", "校准手册修订", "待修订光学设备", "偏振检查"]);

  const readerContext = await browser.newContext();
  try {
    await readerContext.addCookies([
      { name: "labtrack_session", value: process.env.LABTRACK_STUDENT_SESSION!, url: origin },
    ]);
    const reader = await readerContext.newPage();
    const readerTrail = reader.getByRole("navigation", { name: "面包屑导航" });
    await reader.goto(origin + pagePath(leaf.id));
    await expect(readerTrail.getByRole("listitem")).toHaveText(["团队 Wiki", "校准手册", "光学设备", "偏振检查"]);
    const missing = reader.waitForResponse(apiPath(unpublished.id));
    await reader.goto(origin + pagePath(unpublished.id));
    expect((await missing).status()).toBe(404);
    await expect(reader.getByRole("alert")).toBeVisible();
    await expect(readerTrail.getByRole("listitem")).toHaveText(["团队 Wiki", "页面详情"]);
  } finally {
    await readerContext.close();
  }

  await toolbar.getByRole("button", { name: "编辑", exact: true }).click();
  await page.locator(".lt-wiki-main").getByRole("textbox", { name: "标题", exact: true }).fill("偏振校准");
  await toolbar.getByRole("button", { name: "保存草稿" }).click();
  await expect(labels).toHaveText(["团队 Wiki", "校准手册修订", "待修订光学设备", "偏振校准"]);
  await toolbar.getByRole("button", { name: "更多页面操作" }).click();
  await page.getByRole("menuitem", { name: "移动页面" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("combobox", { name: "父页面" }).click();
  await page.getByRole("option", { name: "顶层", exact: true }).click();
  await dialog.getByRole("button", { name: "保存位置" }).click();
  await expect(labels).toHaveText(["团队 Wiki", "偏振校准"]);

  const archiveParent = await create("封存手册", null, false);
  const archiveChild = await create("封存步骤", archiveParent.id, false);
  for (const entry of [archiveChild, archiveParent]) {
    const archived = await page.request.put(apiPath(entry.id) + "/archive", {
      headers,
      data: { revision: entry.revision },
    });
    expect(archived.ok()).toBe(true);
  }
  await page.goto(origin + pagePath(archiveChild.id));
  await expect(labels).toHaveText(["团队 Wiki", "封存手册", "封存步骤"]);
  await expect(page.getByRole("checkbox", { name: "显示已归档页面" })).not.toBeChecked();
  await trail.getByRole("link", { name: "封存手册" }).click();
  await expect(labels).toHaveText(["团队 Wiki", "封存手册"]);
});

test("Wiki 归档筛选更新时保留侧栏页脚和列表滚动位置", async ({ context, page }) => {
  const origin = new URL(process.env.LABTRACK_PUBLIC_URL!).origin;
  const apiPath = origin + "/api/wiki/pages";
  const headers = { Origin: origin };
  await context.addCookies([
    { name: "labtrack_session", value: process.env.LABTRACK_BROWSER_SESSION!, url: origin },
  ]);

  const titles = Array.from({ length: 25 }, (_, i) => `归档筛选示例 ${i + 1}`);
  let firstId = "";
  for (const title of titles) {
    const created = await page.request.post(apiPath, { headers, data: { title } });
    expect(created.status()).toBe(201);
    const { id, revision } = await created.json();
    firstId ||= id;
    if (title === titles.at(-1)) {
      const archived = await page.request.put(`${apiPath}/${id}/archive`, {
        headers,
        data: { revision },
      });
      expect(archived.ok()).toBe(true);
    }
  }

  const sidebar = page.locator(".lt-wiki-sidebar");
  const header = sidebar.locator("> .mt-scroll-layout-header");
  const body = sidebar.locator("> .mt-scroll-layout-content");
  const footer = sidebar.locator("> .mt-scroll-layout-footer");
  const archiveFilter = footer.getByRole("checkbox", { name: "显示已归档页面" });
  const tree = sidebar.getByRole("tree", { name: "团队 Wiki 目录" });
  const archivedTitle = titles.at(-1)!;

  for (const width of [1280, 320]) {
    await page.setViewportSize({ width, height: 640 });
    await page.goto(origin + "/wiki/pages/" + firstId);
    await expect(tree.getByText(titles[0], { exact: true })).toBeVisible();
    await expect(header).toHaveCSS("border-bottom-width", "1px");
    await expect(footer).toHaveCSS("border-top-width", "1px");
    await expect(archiveFilter).toBeInViewport({ ratio: 1 });
    const headerPosition = await header.boundingBox();
    const footerPosition = await footer.boundingBox();
    const scrollTop = await body.evaluate((el) => {
      el.scrollTop = 80;
      return el.scrollTop;
    });
    expect(scrollTop).toBeGreaterThan(0);

    await archiveFilter.click();
    await expect(tree.getByText(archivedTitle, { exact: true })).toBeVisible();
    expect(await footer.boundingBox()).toEqual(footerPosition);
    expect(await body.evaluate((el) => el.scrollTop)).toBe(scrollTop);
    expect(await header.boundingBox()).toEqual(headerPosition);

    await archiveFilter.click();
    await expect(tree.getByText(archivedTitle, { exact: true })).toHaveCount(0);
    expect(await footer.boundingBox()).toEqual(footerPosition);
    expect(await body.evaluate((el) => el.scrollTop)).toBe(scrollTop);
  }

  await sidebar.getByRole("textbox", { name: "搜索 Wiki" }).fill("归档筛选示例");
  const results = sidebar.getByRole("list", { name: "Wiki 搜索结果" });
  await expect(results.getByRole("button", { name: titles[0], exact: true })).toBeVisible();
  const footerPosition = await footer.boundingBox();
  const scrollTop = await body.evaluate((el) => {
    el.scrollTop = 80;
    return el.scrollTop;
  });
  expect(scrollTop).toBeGreaterThan(0);

  const releaseResponse = Promise.withResolvers<void>();
  await page.route(
    (url) => url.pathname === "/api/wiki/pages" && url.searchParams.has("q"),
    async (route) => {
      await releaseResponse.promise;
      await route.continue();
    },
  );

  const archivedResult = results.getByRole("button", { name: new RegExp(archivedTitle) });
  try {
    await archiveFilter.click();
    await expect(archivedResult).toBeVisible();
    expect(await body.evaluate((el) => el.scrollTop)).toBe(scrollTop);
    expect(await footer.boundingBox()).toEqual(footerPosition);

    await archiveFilter.click();
    await expect(archivedResult).toHaveCount(0);
    await expect(results.getByRole("button", { name: titles[0], exact: true })).toBeVisible();
    expect(await body.evaluate((el) => el.scrollTop)).toBe(scrollTop);
    expect(await footer.boundingBox()).toEqual(footerPosition);
  } finally {
    releaseResponse.resolve();
    await page.unrouteAll({ behavior: "wait" });
  }
});

test("Wiki 编辑在侧栏、目录、后退、刷新与退出代办时确认放弃草稿", async ({ context, page }) => {
  const origin = new URL(process.env.LABTRACK_PUBLIC_URL!).origin;
  await context.addCookies([{ name: "labtrack_session", value: process.env.LABTRACK_BROWSER_SESSION!, url: origin }]);
  const headers = { Origin: origin };
  const create = async (title: string) => {
    const response = await page.request.post(origin + "/api/wiki/pages", { headers, data: { title } });
    expect(response.status()).toBe(201);
    return (await response.json()).id as string;
  };
  const id = await create("留稿保护测试页");
  const otherId = await create("留稿保护另一页");
  const path = `${origin}/wiki/pages/${id}`;
  await page.goto(path);
  await page.getByRole("button", { name: "编辑", exact: true }).click();
  const title = page.getByRole("textbox", { name: "标题", exact: true });
  const editor = page.locator('[aria-label="Wiki 正文"][contenteditable="true"]');
  const alert = page.getByRole("alertdialog", { name: "退出编辑？" });
  const stay = alert.getByRole("button", { name: "继续编辑" });
  const discard = alert.getByRole("button", { name: "放弃修改" });
  const main = page.getByRole("navigation", { name: "主导航" });
  const pageLink = page.getByRole("tree", { name: "团队 Wiki 目录" }).getByText("留稿保护另一页", { exact: true });

  await title.fill("未保存的 Wiki 标题");
  await editor.fill("留在当前窗口的正文");
  await main.getByText("学生名册", { exact: true }).click();
  await stay.click();
  await expect(title).toHaveValue("未保存的 Wiki 标题");

  await pageLink.click();
  await stay.click();
  await expect(editor).toHaveText("留在当前窗口的正文");
  await page.evaluate(() => history.back());
  await stay.click();
  await expect(page).toHaveURL(path + "/edit");
  await expect(title).toHaveValue("未保存的 Wiki 标题");

  const unload = page.waitForEvent("dialog");
  await page.evaluate(() => { window.setTimeout(() => location.reload(), 0); });
  const refreshConfirmation = await unload;
  expect(refreshConfirmation.type()).toBe("beforeunload");
  await refreshConfirmation.dismiss();
  await expect(editor).toHaveText("留在当前窗口的正文");

  await pageLink.click();
  await discard.click();
  await expect(page).toHaveURL(`${origin}/wiki/pages/${otherId}`);

  const switched = await page.request.post(origin + "/api/session/impersonation", {
    headers, data: { targetAccountId: process.env.LABTRACK_ADVISOR_ACCOUNT_ID },
  });
  expect(switched.status()).toBe(200);
  await page.goto(path + "/edit");
  await expect(title).toHaveValue("留稿保护测试页");
  await title.fill("代办会话里的草稿标题");
  await editor.fill("代办会话里的草稿正文");
  const restore = page.getByRole("button", { name: "退出切换" });
  await restore.click();
  await stay.click();
  await expect(restore).toBeVisible();
  await expect(editor).toHaveText("代办会话里的草稿正文");
  await restore.click();
  await discard.click();
  await expect(restore).toHaveCount(0);
  await expect(page).toHaveURL(origin + "/students");
  await page.goto(path + "/edit");
  await expect(title).toHaveValue("留稿保护测试页");
  await expect(editor).not.toContainText("代办会话里的草稿正文");
});

test("Wiki 保存等待期间继续编辑，断网重试后保留最新标题和正文", async ({ context, page }) => {
  const origin = new URL(process.env.LABTRACK_PUBLIC_URL!).origin;
  await context.addCookies([{ name: "labtrack_session", value: process.env.LABTRACK_BROWSER_SESSION!, url: origin }]);
  const created = await page.request.post(origin + "/api/wiki/pages", {
    headers: { Origin: origin }, data: { title: "Wiki 等待保存" },
  });
  expect(created.status()).toBe(201);
  const { id } = await created.json();
  const url = `${origin}/wiki/pages/${id}/edit`;
  const draftUrl = `${origin}/api/wiki/pages/${id}/draft`;
  await page.goto(url);
  const title = page.getByRole("textbox", { name: "标题", exact: true });
  const editor = page.locator('[aria-label="Wiki 正文"][contenteditable="true"]');
  const save = page.getByRole("button", { name: "保存草稿", exact: true });

  const committed = Promise.withResolvers<number>();
  const release = Promise.withResolvers<void>();
  await page.route(draftUrl, async (route) => {
    const response = await route.fetch();
    committed.resolve(response.status());
    await release.promise;
    await route.fulfill({ response });
  }, { times: 1 });
  await title.fill("首个提交标题");
  await editor.fill("首个提交正文");
  await save.click();
  expect(await committed.promise).toBe(200);
  await title.fill("后续输入标题");
  await editor.fill("后续输入正文");
  release.resolve();
  await expect(save).toBeEnabled();
  await expect(title).toHaveValue("后续输入标题");
  await expect(editor).toHaveText("后续输入正文");

  await page.route(draftUrl, (route) => route.abort("internetdisconnected"), { times: 1 });
  await save.click();
  await expect(page.locator(".lt-wiki-main").getByRole("alert")).toBeVisible();
  await expect(title).toHaveValue("后续输入标题");
  const retry = page.waitForResponse(draftUrl);
  await save.click();
  expect((await retry).status()).toBe(200);
  await expect(page.getByRole("heading", { name: "后续输入标题", exact: true })).toBeVisible();
  await page.reload();
  await expect(title).toHaveValue("后续输入标题");
  await expect(editor).toHaveText("后续输入正文");
});

test("Wiki 中文选词结束后只查询最终文字，归档切换与清空复用目录", async ({ context, page }) => {
  const origin = new URL(process.env.LABTRACK_PUBLIC_URL!).origin;
  await context.addCookies([{ name: "labtrack_session", value: process.env.LABTRACK_BROWSER_SESSION!, url: origin }]);
  const created = await page.request.post(origin + "/api/wiki/pages", {
    headers: { Origin: origin }, data: { title: "快速搜索校准终态" },
  });
  expect(created.status()).toBe(201);
  const { id } = await created.json();
  const requests: string[] = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (url.pathname === "/api/wiki/pages" && request.method() === "GET") requests.push(url.searchParams.get("q") ?? "");
  });
  await page.goto(`${origin}/wiki/pages/${id}`);
  await expect(page.getByRole("tree", { name: "团队 Wiki 目录" }).getByText("快速搜索校准终态", { exact: true })).toBeVisible();
  await page.clock.install();
  const search = page.getByRole("textbox", { name: "搜索 Wiki" });
  await search.dispatchEvent("compositionstart");
  await search.fill("kuaisu");
  await page.clock.runFor(400);
  expect(requests).toEqual([""]);
  await search.fill("快速");
  await search.dispatchEvent("compositionend");
  await search.fill("快速搜索");
  await search.fill("快速搜索校准终态");
  await page.getByRole("checkbox", { name: "显示已归档页面" }).click();
  await page.clock.runFor(300);
  await expect(page.getByRole("list", { name: "Wiki 搜索结果" }).getByRole("button")).toHaveText("快速搜索校准终态");
  expect(requests).toEqual(["", "快速搜索校准终态"]);

  await search.clear();
  await page.clock.runFor(300);
  await expect(page.getByRole("tree", { name: "团队 Wiki 目录" }).getByText("快速搜索校准终态", { exact: true })).toBeVisible();
  expect(requests).toEqual(["", "快速搜索校准终态"]);
});
