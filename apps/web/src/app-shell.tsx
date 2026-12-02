import { useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import {
  Bell,
  BookOpen,
  BookText,
  CalendarDays,
  ChartColumn,
  Compass,
  DatabaseBackup,
  FileBadge,
  FileText,
  FlaskConical,
  FolderKanban,
  KeyRound,
  Layers,
  Library,
  ListTodo,
  LogOut,
  Presentation,
  ScrollText,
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
  Status,
  Text,
  Title,
  useToast,
  type MenuEntry,
} from "@bixlab/mtone";
import { KIND_LABELS, ROLE_LABELS } from "./api";
import { useSession } from "./auth";
import { peopleRoute } from "./features/people/people-route";
import { canBrowseTasks } from "./features/tasks/TaskFields";
import { backupsPath, navigate, useRoute } from "./router";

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

export function AppShell({ children }: { children: ReactNode }) {
  const { session, runtime, logout } = useSession();
  const { pathname } = useRoute();
  const toast = useToast();

  const actor = session?.effective;
  const isFull = session?.access === "full";
  const isDeparted = session?.access === "departed_read_only";
  const isOwnAccount = Boolean(actor && session?.real.accountId === actor.accountId);
  const isAdmin = Boolean(isFull && actor?.inGroup && actor.roles.includes("admin"));

  const meetingsActive = pathname.startsWith("/meetings") || pathname.startsWith("/presentations");
  const meetingStatsActive = pathname.startsWith("/meeting-stats");
  const publicationsActive = pathname.startsWith("/publications");
  const booksActive = pathname === "/books" || pathname.startsWith("/books/");
  const projectsActive = pathname === "/projects" || pathname.startsWith("/projects/");
  const venuesActive = pathname === "/venues" || pathname.startsWith("/venues/");

  const [meetingsOpen, setMeetingsOpen] = useAutoExpand(meetingsActive || meetingStatsActive);
  const [resultsOpen, setResultsOpen] = useAutoExpand(
    publicationsActive || booksActive || projectsActive || venuesActive,
  );

  const roleLabel = actor
    ? [KIND_LABELS[actor.kind], ...actor.roles.map((r) => ROLE_LABELS[r])].join(" · ")
    : "";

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
        ...(isAdmin
          ? [
              { type: "divider" as const, key: "div-admin" },
              {
                type: "group" as const,
                key: "system-admin",
                label: "系统管理",
                children: [
                  {
                    key: "audit",
                    label: "登录与操作日志",
                    icon: <Icon icon={ScrollText} />,
                    onSelect: () => navigate("/audit"),
                  },
                  {
                    key: "backups",
                    label: "备份与恢复",
                    icon: <Icon icon={DatabaseBackup} />,
                    onSelect: () => navigate(backupsPath),
                  },
                ],
              },
            ]
          : []),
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
            <div className="lt-row">
              <Status
                tone={runtime.healthy ? "green" : runtime.healthy === false ? "red" : "neutral"}
              >
                {runtime.healthy ? "服务正常" : runtime.healthy === false ? "数据库异常" : "检查中"}
              </Status>
            </div>
            {runtime.sha && (
              <Text muted code copyable={{ text: runtime.sha }}>
                {runtime.sha.slice(0, 12)}
              </Text>
            )}
          </div>
        }
      >
        <nav aria-label="主导航">
          {isFull && (
            <>
              <NavGroup label="日常协作">
                {canBrowseTasks(actor) && (
                  <NavItem
                    icon={<Icon icon={ListTodo} />}
                    active={pathname === "/tasks" || pathname.startsWith("/tasks/")}
                    onClick={() => navigate("/tasks")}
                  >
                    任务
                  </NavItem>
                )}
                <NavSubmenu
                  label="组会汇报"
                  icon={<Icon icon={Presentation} />}
                  expanded={meetingsOpen}
                  onExpandedChange={setMeetingsOpen}
                >
                  <NavItem
                    icon={<Icon icon={CalendarDays} />}
                    active={meetingsActive}
                    onClick={() => navigate("/meetings")}
                  >
                    组会
                  </NavItem>
                  <NavItem
                    icon={<Icon icon={ChartColumn} />}
                    active={meetingStatsActive}
                    onClick={() => navigate("/meeting-stats")}
                  >
                    汇报统计
                  </NavItem>
                </NavSubmenu>
                <NavItem
                  icon={<Icon icon={BookOpen} />}
                  active={pathname.startsWith("/wiki")}
                  onClick={() => navigate("/wiki")}
                >
                  团队 Wiki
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
                    icon={<Icon icon={FileText} />}
                    active={publicationsActive}
                    onClick={() => navigate("/publications")}
                  >
                    论文台账
                  </NavItem>
                  <NavItem
                    icon={<Icon icon={BookText} />}
                    active={booksActive}
                    onClick={() => navigate("/books")}
                  >
                    著作台账
                  </NavItem>
                  <NavItem
                    icon={<Icon icon={FolderKanban} />}
                    active={projectsActive}
                    onClick={() => navigate("/projects")}
                  >
                    项目台账
                  </NavItem>
                  <NavItem
                    icon={<Icon icon={Library} />}
                    active={venuesActive}
                    onClick={() => navigate("/venues")}
                  >
                    发表载体
                  </NavItem>
                </NavSubmenu>
                <NavItem
                  icon={<Icon icon={FileBadge} />}
                  active={pathname === "/evidence"}
                  onClick={() => navigate("/evidence")}
                >
                  个人科研佐证
                </NavItem>
              </NavGroup>
              <NavGroup label="团队成员">
                <NavItem
                  icon={peopleRoute.icon}
                  active={pathname === "/" || pathname.startsWith(peopleRoute.href)}
                  onClick={() => navigate(peopleRoute.href)}
                >
                  {peopleRoute.label}
                </NavItem>
                <NavItem
                  icon={<Icon icon={Compass} />}
                  active={pathname.startsWith("/directions")}
                  onClick={() => navigate("/directions")}
                >
                  研究方向
                </NavItem>
              </NavGroup>
            </>
          )}
          {isDeparted && (
            <NavGroup label="科研成果">
              <NavItem
                icon={<Icon icon={FileBadge} />}
                active={pathname === "/evidence"}
                onClick={() => navigate("/evidence")}
              >
                个人科研佐证
              </NavItem>
            </NavGroup>
          )}
        </nav>
      </AdminLayout.Sider>
      <AdminLayout>
        <AdminLayout.Header
          className="lt-app-header"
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
        <AdminLayout.Content>{children}</AdminLayout.Content>
      </AdminLayout>
    </AdminLayout>
  );
}
