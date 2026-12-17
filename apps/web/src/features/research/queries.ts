import { useCallback, useEffect, useState } from "react";
import type { operations } from "@labtrack/api-client";
import { api, errorMessage } from "../../lib/api";

type BoardOperation = operations["listResearchBoard"];
export type BoardQuery = NonNullable<BoardOperation["parameters"]["query"]>;
export type BoardPage = BoardOperation["responses"][200]["content"]["application/json"];
export type StudentRow = BoardPage["rows"][number];
export type BoardStudent = operations["getResearchBoardStudent"]["responses"][200]["content"]["application/json"];
export type BoardTask = BoardStudent["tasks"][number];

type BoardResult<T> = { data?: T; error?: string };

function useBoardRead<T>(
  load: (signal: AbortSignal) => Promise<{ data?: T; error?: unknown }>,
  fallback: string,
): BoardResult<T> {
  const [result, setResult] = useState<BoardResult<T> & { source: typeof load }>();
  useEffect(() => {
    const controller = new AbortController();
    function apply(next: BoardResult<T>) {
      if (!controller.signal.aborted) setResult({ source: load, ...next });
    }
    void load(controller.signal).then((response) => {
      if (response.data) apply({ data: response.data });
      else apply({ error: errorMessage(response.error, fallback) });
    }).catch(() => apply({ error: fallback }));
    return () => controller.abort();
  }, [load, fallback]);
  return result?.source === load ? result : {};
}

export function useResearchBoard({ offset, limit, name, advisorId, directionId, year, mine }: BoardQuery) {
  const load = useCallback((signal: AbortSignal) => api.GET("/api/research/board", {
    params: { query: { offset, limit, name, advisorId, directionId, year, mine } }, signal,
  }), [offset, limit, name, advisorId, directionId, year, mine]);
  return useBoardRead(load, "无法读取科研工作台");
}

export function useResearchBoardStudent(studentId: string) {
  const load = useCallback((signal: AbortSignal) => api.GET("/api/research/board/{studentId}", {
    params: { path: { studentId } }, signal,
  }), [studentId]);
  return useBoardRead(load, "无法读取学生科研记录");
}
