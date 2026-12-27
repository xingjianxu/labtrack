import { Suspense, useEffect } from "react";
import { Alert, Button, Spinner } from "@bixlab/mtone";
import { createRootRoute, Outlet, useMatches } from "@tanstack/react-router";
import { AppShell } from "../layout/AppShell";
import { useSession } from "../features/auth/session";
import { LoginPage } from "../features/auth/LoginPage";
import { StudentDirectoryProvider } from "../features/people/StudentDirectory";
import { SwitchBanner } from "../features/security/SwitchBanner";
import { canUseJournals, canUseMyResearch, canUsePlanning, canUseReports, canUseResearchBoard, canUseTopics, routeRedirect } from "../lib/route-access";
import { backups } from "../lib/route-meta";
import { navigationRoutes } from "../layout/navigation-routes";
import { businessPage, RouteBreadcrumbs } from "../layout/breadcrumbs";
import { navigate, useRoute } from "../lib/navigation";

import { PageLoadFailure, UnknownPage } from "../layout/page-loading";

export const Route = createRootRoute({
  component: RootLayout,
  notFoundComponent: UnknownPage,
  errorComponent: PageLoadFailure,
});

function RootLayout() {
  const { session, loading, invalidSwitch, sessionUnavailable, refreshSession } = useSession();
  const { pathname } = useRoute();
  const { meta, flushContent } = useMatches({
    select: (matches) => ({
      meta: matches[matches.length - 1].staticData,
      flushContent: matches.some((match) => Boolean(match.staticData.flushContent)),
    }),
  });
  const access = meta.access;

  const redirect = loading || invalidSwitch || (!session && sessionUnavailable)
    ? undefined
    : routeRedirect(access, session?.access);
  useEffect(() => {
    if (redirect && pathname !== redirect) navigate(redirect, { replace: true });
  }, [pathname, redirect]);

  if (invalidSwitch) return <main className="lt-auth-page"><SwitchBanner /></main>;
  if (loading) return <main className="lt-auth-page"><Spinner label="加载会话" /></main>;

  if (!session && sessionUnavailable) return <main className="lt-auth-page">
    <Alert tone="warning" title={sessionUnavailable}
      action={<Button onClick={() => void refreshSession()}>重试会话</Button>} />
  </main>;

  if (redirect) return null;
  const outlet = <Suspense fallback={<Spinner label="加载页面" />}><Outlet /></Suspense>;
  if (access === "setup" || access === "complete-profile") return <><SwitchBanner />{outlet}</>;
  if (access === "login" || access === "change-password") return outlet;
  if (!session) return <LoginPage returnTo={pathname} />;

  const admin = session.access === "full" && session.effective.inGroup && session.effective.roles.includes("admin");
  const own = session.real.accountId === session.effective.accountId;
  const parent = typeof meta.parent === "function" ? meta.parent(session) : meta.parent;
  let view = businessPage(outlet, meta.title ?? "找不到页面", parent);
  let useFlush = flushContent;
  if (access === "backup" && !(admin && session.effective.inGroup)) {
    view = businessPage(<Alert tone="error" title="仅在组管理员可使用备份与恢复" />, backups.label);
    useFlush = false;
  } else if (access === "journals" && !canUseJournals(session)) {
    view = businessPage(<Alert tone="error" title="仅在组学生和导师可使用实验日志" />, navigationRoutes.journals);
    useFlush = false;
  } else if (access === "reports" && !canUseReports(session)) {
    view = businessPage(<Alert tone="error" title="仅在组学生和导师可使用周报" />, navigationRoutes.reports);
    useFlush = false;
  } else if (access === "research" && !canUseResearchBoard(session)) {
    view = businessPage(<Alert tone="error" title="仅在组导师可使用科研工作台" />, navigationRoutes.research);
    useFlush = false;
  } else if (access === "topics" && !canUseTopics(session)) {
    view = businessPage(<Alert tone="error" title="仅在组学生和导师可使用研究课题" />, navigationRoutes.topics);
    useFlush = false;
  } else if (access === "planning" && !canUsePlanning(session)) {
    view = businessPage(<Alert tone="error" title="仅在组学生和导师可使用周计划" />, navigationRoutes.planning);
    useFlush = false;
  } else if (access === "my-research" && !canUseMyResearch(session)) {
    view = businessPage(<Alert tone="error" title="仅在组学生可使用我的科研" />, navigationRoutes.myResearch);
    useFlush = false;
  } else if ((access === "admin" && !admin) || (access === "own" && !own)
    || (session.access === "departed_read_only" && access !== "departed" && access !== "own" && access !== "unknown")) {
    view = businessPage(<Alert tone="error" title="当前身份无权访问此页面" />, meta.title ?? "权限受限");
    useFlush = false;
  }

  const accessKey = [
    session.real.accountId,
    session.effective.accountId,
    session.effective.personId,
    session.effective.kind,
    session.effective.inGroup,
    session.access,
    ...session.effective.roles,
  ].join(":");
  return (
    <RouteBreadcrumbs key={accessKey} pathname={pathname} items={view.items}>
      <StudentDirectoryProvider enabled={session.access === "full"}>
        <AppShell flushContent={useFlush}><SwitchBanner />{view.page}</AppShell>
      </StudentDirectoryProvider>
    </RouteBreadcrumbs>
  );
}
