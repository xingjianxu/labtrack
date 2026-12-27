import { useCallback } from "react";
import { createFileRoute } from "@tanstack/react-router";
import type { BoardSearch } from "../features/research/AdvisorBoard";
import { useSession } from "../features/auth/session";
import { boardAttention, boardTodo } from "../features/research/BoardFilters";
import { navigationRoutes } from "../layout/navigation-routes";
import { lazyPage } from "../layout/page-loading";

const AdvisorBoard = lazyPage(() => import("../features/research/AdvisorBoard").then((module) => module.AdvisorBoard));

function uuid(value: unknown) {
  return typeof value === "string" && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value)
    ? value.toLowerCase() : undefined;
}

function integer(value: unknown, min: number, max: number) {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= min && value <= max
    ? value : undefined;
}

export const Route = createFileRoute("/research/")({
  staticData: { access: "research", title: navigationRoutes.research },
  validateSearch(search: Record<string, unknown>): BoardSearch {
    const rawName = search.name;
    const name = (typeof rawName === "string" || typeof rawName === "number" || typeof rawName === "boolean")
      ? String(rawName).trim() : "";
    return {
      offset: integer(search.offset, 0, Number.MAX_SAFE_INTEGER),
      limit: integer(search.limit, 1, 100),
      name: name && Array.from(name).length <= 200 && !name.includes("\0") ? name : undefined,
      advisorId: uuid(search.advisorId),
      directionId: uuid(search.directionId),
      year: integer(search.year, 1, 9999),
      mine: search.mine === true ? true : undefined,
      todo: boardTodo(search.todo),
      attention: boardAttention(search.attention),
      alertId: uuid(search.alertId),
      studentId: uuid(search.studentId),
      position: uuid(search.position),
      positionIndex: integer(search.positionIndex, 0, Number.MAX_SAFE_INTEGER),
    };
  },
  component: ResearchRoute,
});

function ResearchRoute() {
  const { session } = useSession();
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  const changeSearch = useCallback((next: BoardSearch, replace = false) => {
    void navigate({ search: next, replace, resetScroll: false });
  }, [navigate]);
  if (!session) return null;
  const identity = [session.real.accountId, session.effective.accountId, session.effective.roles.join(",")].join(":");
  return <AdvisorBoard key={identity} search={search} changeSearch={changeSearch} />;
}
