import { useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import {
  Award,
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
import { useSession } from "../features/auth/session";
import { canBrowseTasks } from "../features/tasks/TaskFields";
import { WikiBreadcrumb } from "./breadcrumbs";
import { navigationRoutes } from "./navigation-routes";
import { navigate, useRoute } from "../lib/navigation";

const { audit, backups, books, directions, evidence, meetings, meetingStats, people, projects, publications, students, tasks, venues, wiki } = navigationRoutes;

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
  const isDeparted = session?.access === "departed_read_only";
  const isOwnAccount = Boolean(actor && session?.real.accountId === actor.accountId);
  const isAdmin = Boolean(isFull && actor?.inGroup && actor.roles.includes("admin"));

  const meetingsActive = pathname.startsWith(meetings.href) || pathname.startsWith("/presentations");
  const meetingStatsActive = pathname.startsWith(meetingStats.href);
  const publicationsActive = pathname.startsWith(publications.href);
  const booksActive = pathname === books.href || pathname.startsWith(`${books.href}/`);
  const projectsActive = pathname === projects.href || pathname.startsWith(`${projects.href}/`);
  const venuesActive = pathname === venues.href || pathname.startsWith(`${venues.href}/`);
  const ownAchievementsHref = actor ? `/people/${actor.personId}/achievements` : undefined;
  const ownAchievementsActive = Boolean(
    ownAchievementsHref && pathname.toLowerCase() === ownAchievementsHref.toLowerCase(),
  );
  const anyAchievementsActive = pathname.toLowerCase().endsWith("/achievements");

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

  const accountMenuItems: MenuEntry[] = actor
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
              label: "个人学术主页",
              icon: <Icon icon={Award} />,
              onSelect: () => ownAchievementsHref && navigate(ownAchievementsHref),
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
          {isFull && (
            <>
              <NavGroup label="日常协作">
                {canBrowseTasks(actor) && (
                  <NavItem
                    icon={tasks.icon}
                    active={pathname === tasks.href || pathname.startsWith(`${tasks.href}/`)}
                    onClick={() => navigate(tasks.href)}
                  >
                    {tasks.label}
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
                <NavItem
                  icon={<Icon icon={Award} />}
                  active={ownAchievementsActive}
                  onClick={() => ownAchievementsHref && navigate(ownAchievementsHref)}
                >
                  个人学术主页
                </NavItem>
                <NavItem
                  icon={evidence.icon}
                  active={pathname === evidence.href}
                  onClick={() => navigate(evidence.href)}
                >
                  {evidence.label}
                </NavItem>
              </NavGroup>
              <NavGroup label="团队成员">
                <NavItem
                  icon={students.icon}
                  active={
                    pathname === "/"
                    || pathname === students.href
                    || pathname.startsWith(`${students.href}/`)
                    || (!isAdmin && pathname.startsWith(`${people.href}/`) && !anyAchievementsActive)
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
          {isDeparted && (
            <NavGroup label="科研成果">
              <NavItem
                icon={<Icon icon={Award} />}
                active={ownAchievementsActive}
                onClick={() => ownAchievementsHref && navigate(ownAchievementsHref)}
              >
                个人学术主页
              </NavItem>
              <NavItem
                icon={evidence.icon}
                active={pathname === evidence.href}
                onClick={() => navigate(evidence.href)}
              >
                {evidence.label}
              </NavItem>
            </NavGroup>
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
