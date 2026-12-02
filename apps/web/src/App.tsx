import * as React from "react";
import { Alert, Spinner } from "@bixlab/mtone";
import { WikiPage } from "./features/wiki/WikiPage";
import { WikiDirectory } from "./features/wiki/WikiDirectory";
import { BatchAccountsPage } from "./features/people/BatchAccountsPage";
import { AppShell } from "./app-shell";
import { useSession } from "./auth";
import { CompleteProfilePage } from "./features/auth/CompleteProfilePage";
import { LoginPage } from "./features/auth/LoginPage";
import { SetPasswordPage } from "./features/auth/SetPasswordPage";
import { BackupJobPage } from "./features/backups/BackupJobPage";
import { BackupsPage } from "./features/backups/BackupsPage";
import { MeetingDetailPage } from "./features/meetings/MeetingDetailPage";
import { MeetingsPage } from "./features/meetings/MeetingsPage";
import { MeetingStatsPage } from "./features/meetings/MeetingStatsPage";
import { PresentationDetailPage } from "./features/meetings/PresentationDetailPage";
import { DirectionsPage } from "./features/people/DirectionsPage";
import { PersonDetailPage } from "./features/people/PersonDetailPage";
import { MyProfilePage } from "./features/people/MyProfilePage";
import { PeoplePage } from "./features/people/PeoplePage";
import { peopleRoute } from "./features/people/people-route";
import { BookDetailPage, BooksPage } from "./features/results/BooksPage";
import { EvidencePage } from "./features/results/EvidencePage";
import { PublicationDetailPage, PublicationsPage } from "./features/results/PublicationsPage";
import { ProjectDetailPage, ProjectsPage } from "./features/results/ProjectsPage";
import { VenueDetailPage, VenuesPage } from "./features/results/VenuesPage";
import { AccountPage, OwnPasswordPage, SwitchBanner } from "./features/security/AccountSecurity";
import { AuditPage } from "./features/security/AuditPage";
import { NotificationsPage } from "./features/tasks/NotificationsPage";
import { TaskDetailPage } from "./features/tasks/TaskDetailPage";
import { canBrowseTasks } from "./features/tasks/TaskFields";
import { TasksPage } from "./features/tasks/TasksPage";
import { RouteBreadcrumbs, businessPage } from "./route-breadcrumbs";
import { backupsPath, changePasswordPath, navigate, useRoute } from "./router";

export function App() {
  const { session, loading, invalidSwitch, sessionUnavailable } = useSession();
  const { pathname } = useRoute();
  const bookId = /^\/books\/([0-9a-f-]{36})$/i.exec(pathname)?.[1];
  const publicationId = /^\/publications\/([0-9a-f-]{36})$/i.exec(pathname)?.[1];
  const backupJobId = /^\/backups\/jobs\/([0-9a-f-]{36})$/i.exec(pathname)?.[1];
  const backupRoute = pathname === backupsPath || Boolean(backupJobId);
  const setupRoute = pathname === "/set-password" || pathname === "/reset-password" || pathname === "/accept-invitation";
  const passwordChangeRequired = session?.access === "change_password";

  React.useEffect(() => {
    if (loading || invalidSwitch) return;
    if (passwordChangeRequired) {
      if (pathname !== changePasswordPath) {
        navigate(changePasswordPath, { replace: true });
      }
      return;
    }
    if (setupRoute) return;
    if (!session) {
      if (pathname !== "/login" && !backupRoute) {
        navigate("/login", { replace: true });
      }
      return;
    }
    if (session.access === "complete_profile") {
      if (pathname !== "/complete-profile") {
        navigate("/complete-profile", { replace: true });
      }
      return;
    }
    if (session.access === "departed_read_only") {
      if (pathname !== "/profile" && pathname !== "/password" && pathname !== "/evidence" && !publicationId && !bookId && !backupRoute) {
        navigate("/profile", { replace: true });
      }
      return;
    }
    if (pathname === "/" || pathname === "/login" || pathname === "/complete-profile" || pathname === changePasswordPath) {
      navigate(peopleRoute.href, { replace: true });
    }
  }, [loading, pathname, session, invalidSwitch, publicationId, bookId, backupRoute, setupRoute, passwordChangeRequired]);

  if (invalidSwitch) return <main className="lt-auth-page"><SwitchBanner /></main>;

  if (loading) {
    return (
      <main className="lt-auth-page">
        <Spinner label="加载会话" />
      </main>
    );
  }

  if (passwordChangeRequired) {
    return <OwnPasswordPage key={session.real.accountId} required />;
  }

  if (setupRoute) {
    return <><SwitchBanner /><SetPasswordPage key={pathname} reset={pathname === "/reset-password"} invitation={pathname === "/accept-invitation"} /></>;
  }

  if (!session) {
    if (backupRoute && sessionUnavailable) {
      return <main className="lt-auth-page"><Alert tone="warning" title={sessionUnavailable} /></main>;
    }
    return <LoginPage returnTo={backupRoute ? pathname : undefined} />;
  }

  if (session.access === "complete_profile") {
    return <><SwitchBanner /><CompleteProfilePage /></>;
  }

  const meetings = { label: "组会", href: "/meetings" };
  const directions = { label: "研究方向", href: "/directions" };
  const books = { label: "著作台账", href: "/books" };
  const publications = { label: "论文台账", href: "/publications" };
  const projects = { label: "项目台账", href: "/projects" };
  const venues = { label: "发表载体", href: "/venues" };
  const wiki = { label: "团队 Wiki", href: "/wiki" };
  const tasks = { label: "任务", href: "/tasks" };
  const profile = { label: "我的资料", href: "/profile" };
  const backups = { label: "备份与恢复", href: backupsPath };
  let view = businessPage(<PeoplePage />, peopleRoute);
  const personMatch = /^\/people\/([0-9a-f-]{36})$/i.exec(pathname);
  const directionMatch = /^\/directions\/([0-9a-f-]{36})$/i.exec(pathname);
  const meetingMatch = /^\/meetings\/([0-9a-f-]{36})$/i.exec(pathname);
  const presentationMatch = /^\/presentations\/([0-9a-f-]{36})$/i.exec(pathname);
  const projectMatch = /^\/projects\/([0-9a-f-]{36})$/i.exec(pathname);
  const venueMatch = /^\/venues\/([0-9a-f-]{36})$/i.exec(pathname);
  const wikiMatch = /^\/wiki\/pages\/([0-9a-f-]{36})$/i.exec(pathname);
  const taskMatch = /^\/tasks\/([0-9a-f-]{36})$/i.exec(pathname);
  const accountMatch = /^\/people\/([0-9a-f-]{36})\/account$/i.exec(pathname);
  const own = session.real.accountId === session.effective.accountId;
  const admin = session.access === "full" && session.effective.roles.includes("admin");
  const departed = session.access === "departed_read_only";
  if (own && pathname === "/password") {
    view = businessPage(<OwnPasswordPage />, "修改密码");
  } else if (admin && accountMatch) {
    view = businessPage(<AccountPage key={accountMatch[1]} personId={accountMatch[1]} />, "账号管理", peopleRoute);
  } else if (admin && pathname === "/people/batch-accounts") {
    view = businessPage(<BatchAccountsPage />, "批量开户", peopleRoute);
  } else if (admin && pathname === "/audit") {
    view = businessPage(<AuditPage />, "登录与操作日志");
  } else if (backupRoute) {
    if (!admin || !session.effective.inGroup) {
      view = businessPage(<Alert tone="error" title="仅在组管理员可使用备份与恢复" />, backups.label);
    } else if (backupJobId) {
      view = businessPage(<BackupJobPage key={backupJobId} jobId={backupJobId} />, "备份与恢复作业", backups);
    } else {
      view = businessPage(<BackupsPage />, backups.label);
    }
  } else if (publicationId) {
    view = businessPage(<PublicationDetailPage key={publicationId} publicationId={publicationId} />, "论文详情", departed ? profile : publications);
  } else if (bookId) {
    view = businessPage(<BookDetailPage key={bookId} bookId={bookId} />, "著作详情", departed ? profile : books);
  } else if (pathname === "/evidence") {
    view = businessPage(<EvidencePage />, "个人科研佐证");
  } else if (departed || pathname === profile.href) {
    view = businessPage(<MyProfilePage />, profile.label);
  } else if (personMatch) {
    view = businessPage(<PersonDetailPage key={personMatch[1]} personId={personMatch[1]} />, "成员档案", peopleRoute);
  } else if (directionMatch) {
    view = businessPage(<DirectionsPage key={directionMatch[1]} directionId={directionMatch[1]} />, "方向详情", directions);
  } else if (pathname === directions.href) {
    view = businessPage(<DirectionsPage key="list" />, directions.label);
  } else if (pathname === books.href) {
    view = businessPage(<BooksPage />, books.label);
  } else if (pathname === publications.href) {
    view = businessPage(<PublicationsPage />, publications.label);
  } else if (projectMatch) {
    view = businessPage(<ProjectDetailPage key={projectMatch[1]} projectId={projectMatch[1]} />, "项目详情", projects);
  } else if (pathname === projects.href) {
    view = businessPage(<ProjectsPage />, projects.label);
  } else if (venueMatch) {
    view = businessPage(<VenueDetailPage key={venueMatch[1]} venueId={venueMatch[1]} />, "载体详情", venues);
  } else if (pathname === venues.href) {
    view = businessPage(<VenuesPage />, venues.label);
  } else if (wikiMatch) {
    view = businessPage(<WikiPage key={wikiMatch[1]} pageId={wikiMatch[1]} />, "页面详情", wiki);
  } else if (pathname === wiki.href || pathname === "/wiki/pages") {
    view = businessPage(<WikiDirectory />, wiki.label);
  } else if (taskMatch) {
    view = businessPage(<TaskDetailPage key={taskMatch[1]} taskId={taskMatch[1]} />, "任务详情", canBrowseTasks(session.effective) ? tasks : undefined);
  } else if (pathname === tasks.href) {
    view = businessPage(<TasksPage />, tasks.label);
  } else if (pathname === "/notifications") {
    view = businessPage(<NotificationsPage />, "个人通知");
  } else if (presentationMatch) {
    view = businessPage(<PresentationDetailPage key={presentationMatch[1]} presentationId={presentationMatch[1]} />, "汇报材料", meetings);
  } else if (meetingMatch) {
    view = businessPage(<MeetingDetailPage key={meetingMatch[1]} meetingId={meetingMatch[1]} />, "组会详情", meetings);
  } else if (pathname === "/meeting-stats") {
    view = businessPage(<MeetingStatsPage />, "汇报统计");
  } else if (pathname === meetings.href) {
    view = businessPage(<MeetingsPage />, meetings.label);
  }

  const accessKey = [
    session.effective.accountId,
    session.effective.kind,
    session.effective.inGroup,
    session.access,
    ...session.effective.roles,
  ].join(":");
  return (
    <RouteBreadcrumbs key={accessKey} pathname={pathname} items={view.items}>
      <AppShell><SwitchBanner />{view.page}</AppShell>
    </RouteBreadcrumbs>
  );
}
