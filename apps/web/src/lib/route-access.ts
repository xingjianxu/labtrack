import type { SessionInfo } from "./api";

export type RouteAccess =
  | "home" | "login" | "setup" | "change-password" | "complete-profile"
  | "admin" | "backup" | "own" | "departed" | "journals" | "research" | "my-research" | "topics" | "planning" | "guidance" | "reports";

export function canUseJournals(session: SessionInfo | null | undefined) {
  return session?.access === "full" && session.effective.inGroup
    && (session.effective.kind === "student" || session.effective.kind === "advisor");
}

export function canUseResearchBoard(session: SessionInfo | null | undefined) {
  return session?.access === "full" && session.effective.inGroup && session.effective.kind === "advisor";
}

export function canUseMyResearch(session: SessionInfo | null | undefined) {
  return session?.access === "full" && session.effective.inGroup && session.effective.kind === "student";
}

export function canUseTopics(session: SessionInfo | null | undefined) {
  return session?.access === "full" && session.effective.inGroup
    && (session.effective.kind === "student" || session.effective.kind === "advisor");
}

export function canUsePlanning(session: SessionInfo | null | undefined) {
  return session?.access === "full" && session.effective.inGroup
    && (session.effective.kind === "student" || session.effective.kind === "advisor");
}

export function canUseGuidance(session: SessionInfo | null | undefined) {
  return session?.access === "full" && session.effective.inGroup
    && (session.effective.kind === "student" || session.effective.kind === "advisor");
}

export function canUseReports(session: SessionInfo | null | undefined) {
  return session?.access === "full" && session.effective.inGroup
    && (session.effective.kind === "student" || session.effective.kind === "advisor");
}

export function routeRedirect(route: RouteAccess | undefined, access: SessionInfo["access"] | undefined) {
  if (access === "change_password") {
    return route === "change-password" ? undefined : "/change-password";
  }
  if (route === "setup") return;
  if (!access) return route === "login" || route === "backup" ? undefined : "/login";
  if (access === "complete_profile") {
    return route === "complete-profile" ? undefined : "/complete-profile";
  }
  if (access === "departed_read_only") {
    if (route === "departed" || route === "own" || route === "backup") return;
    return "/profile";
  }
  if (route === "home" || route === "login" || route === "complete-profile" || route === "change-password") {
    return "/students";
  }
}
