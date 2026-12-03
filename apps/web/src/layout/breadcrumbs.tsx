import { createContext, useCallback, useContext, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import { Breadcrumb, BreadcrumbProvider, useBreadcrumbs, type BreadcrumbItem } from "@bixlab/mtone";
import { navigate } from "../lib/navigation";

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
  const currentItem = typeof current === "string"
    ? { label: current }
    : { label: current.label, icon: current.icon };
  const items = parent ? [breadcrumbLink(parent), currentItem] : [currentItem];
  return { page, items };
}

type DetailBreadcrumb = {
  pathname: string;
  title: string;
  parents?: readonly BreadcrumbParent[];
};

type RegisterDetail = (title: string, parents?: readonly BreadcrumbParent[]) => () => void;
const DetailBreadcrumbContext = createContext<RegisterDetail | null>(null);

export function RouteBreadcrumbs({ pathname, items, children }: {
  pathname: string;
  items: BreadcrumbItem[];
  children: ReactNode;
}) {
  const [detail, setDetail] = useState<DetailBreadcrumb>();
  const register = useCallback<RegisterDetail>((title, parents) => {
    const entry = { pathname, title, parents };
    setDetail(entry);
    return () => setDetail(current => current === entry ? undefined : current);
  }, [pathname]);

  const currentItems = detail?.pathname === pathname
    ? [
      ...items.slice(0, -1),
      ...(detail.parents?.map(breadcrumbLink) ?? []),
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
  const parentLabel = parent?.label;
  const parentHref = parent?.href;
  const parentIcon = parent?.icon;
  const parents = useMemo(() => parentLabel && parentHref
    ? [{ label: parentLabel, href: parentHref, icon: parentIcon }]
    : undefined, [parentLabel, parentHref, parentIcon]);
  useDetailBreadcrumbTrail(title, parents);
}

export function useDetailBreadcrumbTrail(title?: string | null, parents?: readonly BreadcrumbParent[]) {
  const register = useContext(DetailBreadcrumbContext);
  useLayoutEffect(() => {
    if (register && title) {
      return register(title, parents);
    }
  }, [register, title, parents]);
}

export function WikiBreadcrumb() {
  const items = useBreadcrumbs();
  const viewportRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const viewport = viewportRef.current;
    if (!viewport) return;

    const showCurrent = () => {
      viewport.scrollLeft = viewport.scrollWidth;
    };
    showCurrent();
    const observer = new ResizeObserver(showCurrent);
    observer.observe(viewport);
    return () => observer.disconnect();
  }, [items]);

  return (
    <div className="lt-wiki-breadcrumb" ref={viewportRef}>
      <Breadcrumb
        items={items}
        aria-label="面包屑导航"
        onFocus={(event) => event.target.scrollIntoView({ block: "nearest", inline: "center" })}
      />
    </div>
  );
}
