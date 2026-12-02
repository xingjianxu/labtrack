import type { ReactNode } from "react";
import { AdminLayout, Avatar, Button, NavGroup, NavItem, Popover, Status, Text, Title, useToast } from "@bixlab/mtone";
import { KIND_LABELS, ROLE_LABELS } from "./api";
import { useSession } from "./auth";
import { canManageTasks } from "./features/tasks/TaskFields";
import { backupsPath, navigate, useRoute } from "./router";

export function AppShell({ children }: { children: ReactNode }) {
  const { session, runtime, logout } = useSession();
  const { pathname } = useRoute();
  const toast = useToast();

  const actor = session?.effective;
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

  return (
    <AdminLayout fullHeight>
      <AdminLayout.Sider
        className="lt-app-sider"
        logo={<Title level={4} style={{ margin: 0 }}>LabTrack</Title>}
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
          {session?.access === "full" && (
            <NavGroup label="工作区">
              <NavItem active={pathname.startsWith("/wiki")} onClick={() => navigate("/wiki")}>团队 Wiki</NavItem>
              {(canManageTasks(actor) || actor?.kind === "student") && (
                <NavItem active={pathname === "/tasks" || pathname.startsWith("/tasks/")} onClick={() => navigate("/tasks")}>
                  任务
                </NavItem>
              )}
              <NavItem
                active={pathname.startsWith("/meetings") || pathname.startsWith("/presentations")}
                onClick={() => navigate("/meetings")}
              >
                组会
              </NavItem>
              <NavItem
                active={pathname.startsWith("/meeting-stats")}
                onClick={() => navigate("/meeting-stats")}
              >
                汇报统计
              </NavItem>
              <NavItem active={pathname.startsWith("/publications")} onClick={() => navigate("/publications")}>论文台账</NavItem>
              <NavItem
                active={pathname === "/books" || pathname.startsWith("/books/")}
                onClick={() => navigate("/books")}
              >
                著作台账
              </NavItem>
              <NavItem
                active={pathname === "/projects" || pathname.startsWith("/projects/")}
                onClick={() => navigate("/projects")}
              >
                项目台账
              </NavItem>
              <NavItem active={pathname === "/evidence"} onClick={() => navigate("/evidence")}>
                个人科研佐证
              </NavItem>
              <NavItem
                active={pathname === "/venues" || pathname.startsWith("/venues/")}
                onClick={() => navigate("/venues")}
              >
                发表载体
              </NavItem>
              <NavItem
                active={pathname === "/" || pathname.startsWith("/people")}
                onClick={() => navigate("/people")}
              >
                成员名册
              </NavItem>
              <NavItem active={pathname.startsWith("/directions")} onClick={() => navigate("/directions")}>
                研究方向
              </NavItem>
            </NavGroup>
          )}
          <NavGroup label="账号">
            {session?.access === "departed_read_only" && (
              <NavItem active={pathname === "/evidence"} onClick={() => navigate("/evidence")}>
                个人科研佐证
              </NavItem>
            )}
            {session?.access === "full" && (
              <NavItem active={pathname === "/notifications"} onClick={() => navigate("/notifications")}>
                个人通知
              </NavItem>
            )}
            {session?.real.accountId === actor?.accountId && (
              <NavItem active={pathname === "/password"} onClick={() => navigate("/password")}>修改密码</NavItem>
            )}
            <NavItem active={pathname === "/profile"} onClick={() => navigate("/profile")}>
              我的资料
            </NavItem>
          </NavGroup>
          {session?.access === "full" && actor?.inGroup && actor.roles.includes("admin") && (
            <NavGroup label="系统管理">
              <NavItem active={pathname === "/audit"} onClick={() => navigate("/audit")}>登录与操作日志</NavItem>
              <NavItem active={pathname === backupsPath || pathname.startsWith(backupsPath + "/jobs/")}
                onClick={() => navigate(backupsPath)}>
                备份与恢复
              </NavItem>
            </NavGroup>
          )}
        </nav>
      </AdminLayout.Sider>
      <AdminLayout>
        <AdminLayout.Header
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
              items={[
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
                    { key: "profile", label: "我的资料", onSelect: () => navigate("/profile") },
                    { type: "divider", key: "div-logout" },
                    { key: "logout", label: "退出登录", danger: true, onSelect: handleLogout },
                  ],
                },
              ]}
            />
          )}
        >
          {actor && <Text muted title={roleLabel}>{roleLabel}</Text>}
        </AdminLayout.Header>
        <AdminLayout.Content>{children}</AdminLayout.Content>
      </AdminLayout>
    </AdminLayout>
  );
}
