import { useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import {
  Bell,
  FlaskConical,
  KeyRound,
  Layers,
  LogOut,
  NotebookTabs,
  Presentation,
  User,
  Workflow,
} from "lucide-react";
import {
  AdminLayout,
  Avatar,
  Badge,
  Button,
  Icon,
  NavGroup,
  NavItem,
  NavSubmenu,
  Popover,
  Text,
  Title,
  useToast,
  type MenuEntry,
} from "@bixlab/mtone";
import { SetUnreadCount, useUnreadCount } from "../lib/notification-count";
import { KIND_LABELS, ROLE_LABELS } from "../lib/api";
import { canUseJournals, canUseMyResearch, canUsePlanning, canUseReports, canUseResearchBoard, canUseTopics } from "../lib/route-access";
import { runtimeLabel, useSession } from "../features/auth/session";
import { canBrowseTasks } from "../features/tasks/TaskFields";
import { WikiBreadcrumb } from "./breadcrumbs";
import { navigationRoutes, personalHomeRoute } from "./navigation-routes";
import { navigate, useRoute } from "../lib/navigation";

const { audit, backups, books, directions, evidence, journals, meetings, meetingStats, myResearch, people, planning, projects, publications, reports, research, students, tasks, topics, venues, wiki } = navigationRoutes;

function useAutoExpand(active: boolean, defaultOpen = true) {
  const [expanded, setExpanded] = useState(defaultOpen || active);
  const prevActive = useRef(active);
  useEffect(() => {
    if (active && !prevActive.current) {
      setExpanded(true);
    }
    prevActive.current = active;
  }, [active]);
  return [expanded, setExpanded] as const;
}

export function AppShell({
  children,
  flushContent = false,
}: {
  children: ReactNode;
  flushContent?: boolean;
}) {
  const { session, runtime, refreshRuntime, logout } = useSession();
  const { pathname } = useRoute();
  const toast = useToast();

  const actor = session?.effective;
  const isFull = session?.access === "full";
  const [unread, setUnread] = useUnreadCount(isFull ? actor?.accountId : undefined, pathname === "/notifications");
  const isOwnAccount = Boolean(actor && session?.real.accountId === actor.accountId);
  const isAdmin = Boolean(isFull && actor?.inGroup && actor.roles.includes("admin"));

  const normalizedPath = pathname.replace(/\/+$/, "").toLowerCase();
  const topicsActive = normalizedPath === topics.href || normalizedPath.startsWith(`${topics.href}/`);
  const tasksActive = pathname === tasks.href || pathname.startsWith(`${tasks.href}/`);
  const planningActive = normalizedPath === planning.href;
  const journalsActive = normalizedPath === journals.href;
  const reportsActive = normalizedPath === reports.href || normalizedPath.startsWith(`${reports.href}/`);
  const meetingsActive = pathname.startsWith(meetings.href) || pathname.startsWith("/presentations");
  const meetingStatsActive = pathname.startsWith(meetingStats.href);
  const publicationsActive = pathname.startsWith(publications.href);
  const booksActive = pathname === books.href || pathname.startsWith(`${books.href}/`);
  const projectsActive = pathname === projects.href || pathname.startsWith(`${projects.href}/`);
  const venuesActive = pathname === venues.href || pathname.startsWith(`${venues.href}/`);
  const home = actor && personalHomeRoute(actor.personId);
  const ownAchievementsActive = Boolean(
    home && normalizedPath === home.href.toLowerCase(),
  );

  const [topicsTasksOpen, setTopicsTasksOpen] = useAutoExpand(topicsActive || tasksActive, false);
  const [recordsOpen, setRecordsOpen] = useAutoExpand(
    planningActive || journalsActive || reportsActive,
    false,
  );
  const [meetingsOpen, setMeetingsOpen] = useAutoExpand(meetingsActive || meetingStatsActive);
  const [resultsOpen, setResultsOpen] = useAutoExpand(
    publicationsActive || booksActive || projectsActive || venuesActive,
  );

  type NavRoute = (typeof navigationRoutes)[keyof typeof navigationRoutes];
  type NavBranchItem = { route: NavRoute; active: boolean };
  const isNavBranchItem = (item: NavBranchItem | false | undefined): item is NavBranchItem => Boolean(item);
  const topicTaskItems = [
    canUseTopics(session) && { route: topics, active: topicsActive },
    canBrowseTasks(actor) && { route: tasks, active: tasksActive },
  ].filter(isNavBranchItem);
  const recordItems = [
    canUsePlanning(session) && { route: planning, active: planningActive },
    canUseJournals(session) && { route: journals, active: journalsActive },
    canUseReports(session) && { route: reports, active: reportsActive },
  ].filter(isNavBranchItem);

  const renderNavBranch = (
    label: string,
    icon: ReactNode,
    items: NavBranchItem[],
    expanded: boolean,
    onExpandedChange: (next: boolean) => void,
  ) => {
    if (items.length === 0) return null;
    if (items.length === 1) {
      const { route, active } = items[0];
      return (
        <NavItem icon={route.icon} active={active} onClick={() => navigate(route.href)}>
          {route.label}
        </NavItem>
      );
    }
    return (
      <NavSubmenu
        label={label}
        icon={icon}
        boldWhenChildActive
        expanded={expanded}
        onExpandedChange={onExpandedChange}
      >
        {items.map(({ route, active }) => (
          <NavItem key={route.href} icon={route.icon} active={active} onClick={() => navigate(route.href)}>
            {route.label}
          </NavItem>
        ))}
      </NavSubmenu>
    );
  };

  const roleLabel = actor
    ? [KIND_LABELS[actor.kind], ...actor.roles.map((r) => ROLE_LABELS[r])].join(" · ")
    : "";
  const runtimeTone = runtime.status === "healthy" ? "success" : runtime.status === "database-unavailable" ? "danger" : "secondary";

  const handleLogout = async () => {
    try {
      if (await logout()) navigate("/login", { replace: true });
    } catch (error) {
      toast.error({ title: error instanceof Error ? error.message : "退出登录失败，请重试" });
    }
  };

  const accountMenuItems: MenuEntry[] = actor && home
    ? [
        {
          type: "group",
          key: "identity",
          label: (
            <div className="lt-app-account-identity">
              <Text strong>{actor.name}</Text>
              <Text muted>{roleLabel}</Text>
            </div>
          ),
          children: [
            {
              key: "profile",
              label: "我的资料",
              icon: <Icon icon={User} />,
              onSelect: () => navigate("/profile"),
            },
            {
              key: "achievements",
              label: home.label,
              icon: home.icon,
              onSelect: () => navigate(home.href),
            },
            ...(isFull
              ? [
                  {
                    key: "notifications",
                    label: "个人通知",
                    icon: <Icon icon={Bell} />,
                    onSelect: () => navigate("/notifications"),
                  },
                ]
              : []),
            ...(isOwnAccount
              ? [
                  {
                    key: "password",
                    label: "修改密码",
                    icon: <Icon icon={KeyRound} />,
                    onSelect: () => navigate("/password"),
                  },
                ]
              : []),
          ],
        },
        { type: "divider", key: "div-logout" },
        {
          key: "logout",
          label: "退出登录",
          icon: <Icon icon={LogOut} />,
          danger: true,
          onSelect: handleLogout,
        },
      ]
    : [];

  return (
    <AdminLayout fullHeight>
      <AdminLayout.Sider
        className="lt-app-sider"
        collapsible
        storageKey="labtrack-sider"
        breakpoint={768}
        logo={
          <div className="lt-app-brand">
            <Icon icon={FlaskConical} size="lg" tone="accent" />
            <Title level={4} style={{ margin: 0 }}>LabTrack</Title>
          </div>
        }
        collapsedLogo={
          <div className="lt-app-brand">
            <Icon icon={FlaskConical} size="lg" tone="accent" label="LabTrack" />
          </div>
        }
        version={
          <div className="lt-sha-footer" data-testid="runtime-version">
            <Text
              type={runtimeTone}
              title={runtimeLabel(runtime)}
              code
              copyable={runtime.sha ? { text: runtime.sha } : false}
            >
              {runtime.sha?.slice(0, 12) ?? "版本未知"}
            </Text>
            {runtime.status !== "checking" && runtime.status !== "healthy" && (
              <Button size="sm" variant="ghost" onClick={() => void refreshRuntime()}>重试诊断</Button>
            )}
          </div>
        }
      >
        <nav aria-label="主导航">
          {home && (
            <NavGroup>
              <NavItem
                icon={home.icon}
                active={ownAchievementsActive || normalizedPath === evidence.href}
                onClick={() => navigate(home.href)}
              >
                {home.label}
              </NavItem>
            </NavGroup>
          )}
          {isFull && (
            <>
              <NavGroup label="日常协作">
                {canUseResearchBoard(session) && (
                  <NavItem
                    icon={research.icon} active={normalizedPath === research.href}
                    onClick={() => navigate(research.href)}
                  >
                    {research.label}
                  </NavItem>
                )}
                {canUseMyResearch(session) && (
                  <NavItem
                    icon={myResearch.icon} active={normalizedPath === myResearch.href}
                    onClick={() => navigate(myResearch.href)}
                  >
                    {myResearch.label}
                  </NavItem>
                )}
                {renderNavBranch("课题与任务", <Icon icon={Workflow} />, topicTaskItems, topicsTasksOpen, setTopicsTasksOpen)}
                {renderNavBranch("过程记录", <Icon icon={NotebookTabs} />, recordItems, recordsOpen, setRecordsOpen)}
                <NavSubmenu
                  label="组会汇报"
                  icon={<Icon icon={Presentation} />}
                  boldWhenChildActive
                  expanded={meetingsOpen}
                  onExpandedChange={setMeetingsOpen}
                >
                  <NavItem
                    icon={meetings.icon}
                    active={meetingsActive}
                    onClick={() => navigate(meetings.href)}
                  >
                    {meetings.label}
                  </NavItem>
                  <NavItem
                    icon={meetingStats.icon}
                    active={meetingStatsActive}
                    onClick={() => navigate(meetingStats.href)}
                  >
                    {meetingStats.label}
                  </NavItem>
                </NavSubmenu>
                <NavItem
                  icon={wiki.icon}
                  active={pathname.startsWith(wiki.href)}
                  onClick={() => navigate(wiki.href)}
                >
                  {wiki.label}
                </NavItem>
              </NavGroup>
              <NavGroup label="科研成果">
                <NavSubmenu
                  label="成果台账"
                  icon={<Icon icon={Layers} />}
                  boldWhenChildActive
                  expanded={resultsOpen}
                  onExpandedChange={setResultsOpen}
                >
                  <NavItem
                    icon={publications.icon}
                    active={publicationsActive}
                    onClick={() => navigate(publications.href)}
                  >
                    {publications.label}
                  </NavItem>
                  <NavItem
                    icon={books.icon}
                    active={booksActive}
                    onClick={() => navigate(books.href)}
                  >
                    {books.label}
                  </NavItem>
                  <NavItem
                    icon={projects.icon}
                    active={projectsActive}
                    onClick={() => navigate(projects.href)}
                  >
                    {projects.label}
                  </NavItem>
                  <NavItem
                    icon={venues.icon}
                    active={venuesActive}
                    onClick={() => navigate(venues.href)}
                  >
                    {venues.label}
                  </NavItem>
                </NavSubmenu>
              </NavGroup>
              <NavGroup label="团队成员">
                <NavItem
                  icon={students.icon}
                  active={
                    pathname === "/"
                    || pathname === students.href
                    || pathname.startsWith(`${students.href}/`)
                    || (!isAdmin && pathname.startsWith(`${people.href}/`) && !ownAchievementsActive)
                  }
                  onClick={() => navigate(students.href)}
                >
                  {students.label}
                </NavItem>
                <NavItem
                  icon={directions.icon}
                  active={pathname.startsWith(directions.href)}
                  onClick={() => navigate(directions.href)}
                >
                  {directions.label}
                </NavItem>
              </NavGroup>
              {isAdmin && (
                <NavGroup label="系统管理">
                  <NavItem
                    icon={people.icon}
                    active={
                      pathname === people.href
                      || (pathname.startsWith(`${people.href}/`) && !ownAchievementsActive)
                    }
                    onClick={() => navigate(people.href)}
                  >
                    {people.label}
                  </NavItem>
                  <NavItem
                    icon={audit.icon}
                    active={pathname === audit.href || pathname.startsWith(`${audit.href}/`)}
                    onClick={() => navigate(audit.href)}
                  >
                    {audit.label}
                  </NavItem>
                  <NavItem
                    icon={backups.icon}
                    active={pathname === backups.href || pathname.startsWith(`${backups.href}/`)}
                    onClick={() => navigate(backups.href)}
                  >
                    {backups.label}
                  </NavItem>
                </NavGroup>
              )}
            </>
          )}
        </nav>
      </AdminLayout.Sider>
      <AdminLayout>
        <AdminLayout.Header
          className="lt-app-header"
          breadcrumb={pathname.toLowerCase().startsWith(wiki.href + "/pages/") ? <WikiBreadcrumb /> : undefined}
          extra={actor && <div className="lt-row">
            {isFull && <Badge className="lt-header-unread" count={unread} max={99} size="sm">
              <Button variant="ghost" size="sm" aria-label={unread ? `个人通知，${unread} 条未读` : "个人通知"}
                onClick={() => navigate("/notifications")}><Icon icon={Bell} /></Button>
            </Badge>}
            <Popover.Menu
              align="end"
              label="账户操作"
              trigger={
                <Button
                  className="lt-app-account"
                  variant="ghost"
                  preset="dropdown"
                  aria-label={actor.name}
                  leftSection={<Avatar name={actor.name} size={24} aria-hidden="true" />}
                >
                  <Text className="lt-app-account-name" ellipsis>{actor.name}</Text>
                </Button>
              }
              items={accountMenuItems}
            />
          </div>}
        />
        <AdminLayout.Content className={flushContent ? "lt-app-content--flush" : undefined}>
          <SetUnreadCount value={setUnread}>{children}</SetUnreadCount>
        </AdminLayout.Content>
      </AdminLayout>
    </AdminLayout>
  );
}
