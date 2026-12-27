import { useCallback, useEffect, useMemo } from "react";
import { LEDGER_PAGE_SIZE } from "./queries";
import { navigate, useRoute } from "../../lib/navigation";

export function useLedgerLocation() {
  const { pathname, search } = useRoute();
  const filters = useMemo(() => new URLSearchParams(search), [search]);
  const pageParam = filters.get("page");
  const page = pageParam && /^[1-9]\d{0,7}$/.test(pageParam) ? Number(pageParam) : 1;

  const change = useCallback((patch: Record<string, string | null | undefined>, nextPage = 1) => {
    const current = new URL(window.location.href);
    if (current.pathname !== pathname) return;
    const params = current.searchParams;
    for (const [key, value] of Object.entries({ ...patch, page: nextPage > 1 ? String(nextPage) : undefined })) {
      if (value) params.set(key, value);
      else params.delete(key);
    }
    const target = pathname + current.search + current.hash;
    if (target !== window.location.pathname + window.location.search + window.location.hash) {
      navigate(target, { replace: true });
    }
  }, [pathname]);

  const setPage = useCallback((nextPage: number) => change({}, nextPage), [change]);
  return { filters, page, change, setPage };
}

// A saved link or a return from the last detail can point beyond the new total.
export function useLedgerPageBounds(page: number, total: number | undefined, setPage: (page: number) => void) {
  useEffect(() => {
    if (total === undefined) return;
    const last = Math.max(1, Math.ceil(total / LEDGER_PAGE_SIZE));
    if (page > last) setPage(last);
  }, [page, total, setPage]);
}
