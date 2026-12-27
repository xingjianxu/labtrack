import { Alert, Button } from "@bixlab/mtone";
import type { ErrorComponentProps } from "@tanstack/react-router";
import { lazy, type ComponentType } from "react";
import { PageLink } from "../lib/page-link";
import { useSession } from "../features/auth/session";

class PageLoadError extends Error {}

// Resolve after the root route has checked access. A replaced asset is handled
// by the error boundary and never triggers a reload during rendering.
export function lazyPage<T extends ComponentType<any>>(load: () => Promise<T>) {
  return lazy(async () => {
    try {
      return { default: await load() };
    } catch (cause) {
      throw new PageLoadError("页面资源加载失败", { cause });
    }
  });
}

export function PageLoadFailure({ error }: ErrorComponentProps) {
  const failedImport = error instanceof PageLoadError;
  return <Alert
    tone="error"
    title={failedImport ? "页面资源加载失败" : "页面加载失败"}
    description={failedImport ? "如果系统已更新，请在保存编辑后刷新页面。" : undefined}
    action={<Button onClick={() => window.location.reload()}>刷新页面</Button>}
  />;
}

export function UnknownPage() {
  const { session } = useSession();
  const home = session?.access === "departed_read_only" ? "/profile" : "/students";
  return <Alert tone="warning" title="找不到页面" action={<PageLink href={home}>返回首页</PageLink>} />;
}
