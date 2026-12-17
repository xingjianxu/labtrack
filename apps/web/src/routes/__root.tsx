import { useEffect } from "react";
import { Alert, Spinner } from "@bixlab/mtone";
import { createRootRoute, Outlet, useMatches } from "@tanstack/react-router";
import { AppShell } from "../layout/AppShell";
import { useSession } from "../features/auth/session";
import { LoginPage } from "../features/auth/LoginPage";
import { MyProfilePage } from "../features/people/MyProfilePage";
import { StudentDirectoryProvider } from "../features/people/StudentDirectory";
import { StudentsPage } from "../features/people/StudentsPage";
import { SwitchBanner } from "../features/security/AccountSecurity";
import { canUseGuidance, canUseJournals, canUseMyResearch, canUsePlanning, canUseReports, canUseResearchBoard, canUseTopics, routeRedirect } from "../lib/route-access";
import { backups, profile } from "../lib/route-meta";
import { navigationRoutes } from "../layout/navigation-routes";
import { businessPage, RouteBreadcrumbs } from "../layout/breadcrumbs";
import { navigate, useRoute } from "../lib/navigation";

export const Route = createRootRoute({ component: RootLayout, notFoundComponent: StudentsPage });

function RootLayout() {
  const { session, loading, invalidSwitch, sessionUnavailable } = useSession();
  const { pathname } = useRoute();
  const { meta, flushContent } = useMatches({
    select: (matches) => ({
      meta: matches[matches.length - 1].staticData,
      flushContent: matches.some((match) => Boolean(match.staticData.flushContent)),
    }),
  });
  const access = meta.access;

  const redirect = loading || invalidSwitch ? undefined : routeRedirect(access, session?.access)
    ?? (access === "my-research" && !canUseMyResearch(session) ? navigationRoutes.students.href : undefined);
  useEffect(() => {
    if (redirect && pathname !== redirect) navigate(redirect, { replace: true });
  }, [pathname, redirect]);

  if (invalidSwitch) return <main className="lt-auth-page"><SwitchBanner /></main>;
  if (loading) return <main className="lt-auth-page"><Spinner label="加载会话" /></main>;

  if (redirect) return null;
  if (access === "setup" || access === "complete-profile") return <><SwitchBanner /><Outlet /></>;
  if (access === "login" || access === "change-password") return <Outlet />;
  if (!session) {
    if (sessionUnavailable) return <main className="lt-auth-page"><Alert tone="warning" title={sessionUnavailable} /></main>;
    return <LoginPage returnTo={pathname} />;
  }

  const admin = session.access === "full" && session.effective.roles.includes("admin");
  const own = session.real.accountId === session.effective.accountId;
  const parent = typeof meta.parent === "function" ? meta.parent(session) : meta.parent;
  let view = businessPage(<Outlet />, meta.title ?? navigationRoutes.students, parent);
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
  } else if (access === "guidance" && !canUseGuidance(session)) {
    view = businessPage(<Alert tone="error" title="仅在组学生和导师可使用指导" />, navigationRoutes.guidance);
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
  } else if ((access === "admin" && !admin) || (access === "own" && !own)) {
    view = session.access === "departed_read_only"
      ? businessPage(<MyProfilePage />, profile.label)
      : businessPage(<StudentsPage />, navigationRoutes.students);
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
