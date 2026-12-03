import type { SessionInfo } from "./api";
import type { BreadcrumbItem } from "@bixlab/mtone";
import type { RouteAccess } from "./route-access";

type Parent = { label: string; href: string; icon?: BreadcrumbItem["icon"] };

declare module "@tanstack/react-router" {
  interface StaticDataRouteOption {
    access?: RouteAccess;
    flushContent?: boolean;
    title?: string | Pick<Parent, "label" | "icon">;
    parent?: Parent | ((session: SessionInfo) => Parent | undefined);
  }
}

export const profile = { label: "我的资料", href: "/profile" };
export const backups = { label: "备份与恢复", href: "/backups" };

export function resultParent(list: Parent) {
  return (session: SessionInfo) => session.access === "departed_read_only" ? profile : list;
}

export function recordParams<T extends Record<string, string>>(params: T): T | false {
  return Object.values(params).every(value => /^[0-9a-f-]{36}$/i.test(value)) ? params : false;
}
