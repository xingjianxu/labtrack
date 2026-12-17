import { useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import {
  Bell,
  FlaskConical,
  KeyRound,
  Layers,
  LogOut,
  Presentation,
  User,
} from "lucide-react";
import {
  AdminLayout,
  Avatar,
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
import { KIND_LABELS, ROLE_LABELS } from "../lib/api";
import { canUseGuidance, canUseJournals, canUseMyResearch, canUsePlanning, canUseReports, canUseResearchBoard, canUseTopics } from "../lib/route-access";
import { useSession } from "../features/auth/session";
import { canBrowseTasks } from "../features/tasks/TaskFields";
import { WikiBreadcrumb } from "./breadcrumbs";
import { navigationRoutes, personalHomeRoute } from "./navigation-routes";
import { navigate, useRoute } from "../lib/navigation";

const { audit, backups, books, directions, evidence, guidance, journals, meetings, meetingStats, myResearch, people, planning, projects, publications, reports, research, students, tasks, topics, venues, wiki } = navigationRoutes;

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
  const { session, runtime, logout } = useSession();
  const { pathname } = useRoute();
  const toast = useToast();

  const actor = session?.effective;
  const isFull = session?.access === "full";
  const isOwnAccount = Boolean(actor && session?.real.accountId === actor.accountId);
  const isAdmin = Boolean(isFull && actor?.inGroup && actor.roles.includes("admin"));

  const meetingsActive = pathname.startsWith(meetings.href) || pathname.startsWith("/presentations");
  const meetingStatsActive = pathname.startsWith(meetingStats.href);
  const publicationsActive = pathname.startsWith(publications.href);
  const booksActive = pathname === books.href || pathname.startsWith(`${books.href}/`);
  const projectsActive = pathname === projects.href || pathname.startsWith(`${projects.href}/`);
  const venuesActive = pathname === venues.href || pathname.startsWith(`${venues.href}/`);
  const normalizedPath = pathname.replace(/\/+$/, "").toLowerCase();
  const home = actor && personalHomeRoute(actor.personId);
  const ownAchievementsActive = Boolean(
    home && normalizedPath === home.href.toLowerCase(),
  );

  const [meetingsOpen, setMeetingsOpen] = useAutoExpand(meetingsActive || meetingStatsActive);
  const [resultsOpen, setResultsOpen] = useAutoExpand(
    publicationsActive || booksActive || projectsActive || venuesActive,
  );

  const roleLabel = actor
    ? [KIND_LABELS[actor.kind], ...actor.roles.map((r) => ROLE_LABELS[r])].join(" · ")
    : "";
  const runtimeTone = runtime.healthy === null ? "secondary" : runtime.healthy ? "success" : "danger";
  const runtimeLabel = runtime.healthy === null ? "检查中" : runtime.healthy ? "服务正常" : "服务异常";

  const handleLogout = async () => {
    try {
      await logout();
      navigate("/login", { replace: true });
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
              title={runtimeLabel}
              code
              copyable={runtime.sha ? { text: runtime.sha } : false}
            >
              {runtime.sha?.slice(0, 12) ?? "版本未知"}
            </Text>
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
                {canUseTopics(session) && (
                  <NavItem
                    icon={topics.icon}
                    active={normalizedPath === topics.href || normalizedPath.startsWith(`${topics.href}/`)}
                    onClick={() => navigate(topics.href)}
                  >
                    {topics.label}
                  </NavItem>
                )}
                {canBrowseTasks(actor) && (
                  <NavItem
                    icon={tasks.icon}
                    active={pathname === tasks.href || pathname.startsWith(`${tasks.href}/`)}
                    onClick={() => navigate(tasks.href)}
                  >
                    {tasks.label}
                  </NavItem>
                )}
                {canUsePlanning(session) && (
                  <NavItem
                    icon={planning.icon} active={normalizedPath === planning.href}
                    onClick={() => navigate(planning.href)}
                  >
                    {planning.label}
                  </NavItem>
                )}
                {canUseJournals(session) && (
                  <NavItem
                    icon={journals.icon} active={normalizedPath === journals.href}
                    onClick={() => navigate(journals.href)}
                  >
                    {journals.label}
                  </NavItem>
                )}
                {canUseReports(session) && (
                  <NavItem
                    icon={reports.icon} active={normalizedPath === reports.href || normalizedPath.startsWith(`${reports.href}/`)}
                    onClick={() => navigate(reports.href)}
                  >
                    {reports.label}
                  </NavItem>
                )}
                {canUseGuidance(session) && (
                  <NavItem
                    icon={guidance.icon} active={normalizedPath === guidance.href}
                    onClick={() => navigate(guidance.href)}
                  >
                    {guidance.label}
                  </NavItem>
                )}
                <NavSubmenu
                  label="组会汇报"
                  icon={<Icon icon={Presentation} />}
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
          extra={actor && (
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
          )}
        />
        <AdminLayout.Content className={flushContent ? "lt-app-content--flush" : undefined}>
          {children}
        </AdminLayout.Content>
      </AdminLayout>
    </AdminLayout>
  );
}
