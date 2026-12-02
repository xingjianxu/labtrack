import { createContext, useCallback, useContext, useLayoutEffect, useState } from "react";
import type { ReactNode } from "react";
import { BreadcrumbProvider, type BreadcrumbItem } from "@bixlab/mtone";
import { navigate } from "./router";

type BreadcrumbLabel = Pick<BreadcrumbItem, "label" | "icon">;
type BreadcrumbParent = { label: string; href: string; icon?: BreadcrumbItem["icon"] };

function breadcrumbLink({ label, href, icon }: BreadcrumbParent): BreadcrumbItem {
  return {
    key: href,
    label: <span title={label}>{label}</span>,
    icon,
    href,
    onClick(event) {
      if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      navigate(href);
    },
  };
}

export function businessPage(page: ReactNode, current: string | BreadcrumbLabel, parent?: BreadcrumbParent) {
  const { label, icon } = typeof current === "string" ? { label: current, icon: undefined } : current;
  const currentItem = { label, icon };
  const items = parent ? [breadcrumbLink(parent), currentItem] : [currentItem];
  return { page, items };
}

type DetailBreadcrumb = {
  pathname: string;
  title: string;
  parent?: BreadcrumbItem;
};

type RegisterDetail = (title: string, parent?: BreadcrumbItem) => () => void;
const DetailBreadcrumbContext = createContext<RegisterDetail | null>(null);

export function RouteBreadcrumbs({ pathname, items, children }: {
  pathname: string;
  items: BreadcrumbItem[];
  children: ReactNode;
}) {
  const [detail, setDetail] = useState<DetailBreadcrumb>();
  const register = useCallback<RegisterDetail>((title, parent) => {
    const entry = { pathname, title, parent };
    setDetail(entry);
    return () => setDetail(current => current === entry ? undefined : current);
  }, [pathname]);

  const currentItems = detail?.pathname === pathname
    ? [
      ...items.slice(0, -1),
      ...(detail.parent ? [detail.parent] : []),
      { ...items.at(-1), label: <span title={detail.title}>{detail.title}</span> },
    ]
    : items;

  return (
    <DetailBreadcrumbContext.Provider value={register}>
      <BreadcrumbProvider items={currentItems}>{children}</BreadcrumbProvider>
    </DetailBreadcrumbContext.Provider>
  );
}

export function useDetailBreadcrumb(title?: string | null, parent?: BreadcrumbParent) {
  const register = useContext(DetailBreadcrumbContext);
  const parentLabel = parent?.label;
  const parentHref = parent?.href;
  const parentIcon = parent?.icon;
  useLayoutEffect(() => {
    if (register && title) {
      return register(title, parentLabel && parentHref
        ? breadcrumbLink({ label: parentLabel, href: parentHref, icon: parentIcon })
        : undefined);
    }
  }, [register, title, parentLabel, parentHref, parentIcon]);
}
