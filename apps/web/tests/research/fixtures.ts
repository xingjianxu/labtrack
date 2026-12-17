import { test as base, type BrowserContext, type Page } from "@playwright/test";

function readEnvironmentJSON<T>(name: string): T {
  const value = process.env[name];
  if (!value) throw new Error(`Run the research browser suite through tools/test-run tools/test-research (${name})`);
  return JSON.parse(value) as T;
}

export function researchData<T>() {
  return readEnvironmentJSON<T>("LABTRACK_RESEARCH_DATA");
}

export function researchUrl(path: string) {
  return new URL(path, process.env.LABTRACK_PUBLIC_URL).href;
}

export async function openGroupedNav(page: Page, group: string, item: string) {
  const nav = page.getByRole("navigation", { name: "主导航" });
  const trigger = nav.getByRole("button", { name: group, exact: true });
  const target = nav.getByRole("button", { name: item, exact: true });
  await trigger.or(target).first().waitFor();
  if ((await trigger.isVisible()) && (await trigger.getAttribute("aria-expanded")) !== "true") {
    await trigger.click();
  }
  await target.click();
}

export const test = base.extend<{ researchPage: (actor: string) => Promise<Page> }>({
  researchPage: async ({ browser }, use) => {
    const sessions = readEnvironmentJSON<Record<string, string>>("LABTRACK_RESEARCH_SESSIONS");
    const contexts = new Set<BrowserContext>();
    try {
      await use(async (actor) => {
        const session = sessions[actor];
        if (!session) throw new Error(`Missing research test session for ${actor}`);
        const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
        contexts.add(context);
        await context.addCookies([{ name: "labtrack_session", value: session, url: researchUrl("/") }]);
        return context.newPage();
      });
    } finally {
      await Promise.all([...contexts].map((context) => context.close()));
    }
  },
});

test.use({ launchOptions: { executablePath: process.env.LABTRACK_CHROMIUM } });
