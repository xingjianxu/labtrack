import type { components, operations } from "@labtrack/api-client";
import { api } from "../../lib/api";

export type Direction = components["schemas"]["Direction"];
export type DirectionDetail = components["schemas"]["DirectionDetail"];
export type PeopleQuery = NonNullable<operations["listPeople"]["parameters"]["query"]>;
export type ResearchHistoryQuery = NonNullable<operations["listResearchHistory"]["parameters"]["query"]>;
export type ResearchOverviewData = components["schemas"]["ResearchOverview"];
export type ResearchPage = operations["listResearchHistory"]["responses"][200]["content"]["application/json"];

export function researchAgendaHref(studentId: string) {
  return `/meetings?${new URLSearchParams({ agendaStudentId: studentId })}`;
}

export function listPeople({ query, signal }: { query?: PeopleQuery; signal?: AbortSignal } = {}) {
  return api.GET("/api/people", { params: { query }, signal });
}

export function getPerson(personId: string, signal?: AbortSignal) {
  return api.GET("/api/people/{personId}", { params: { path: { personId } }, signal });
}

export function listResearchHistory(personId: string, query: ResearchHistoryQuery, signal: AbortSignal) {
  return api.GET("/api/people/{personId}/research", {
    params: { path: { personId }, query },
    signal,
  });
}

export function listDirections({ name, signal }: { name?: string; signal?: AbortSignal } = {}) {
  return api.GET("/api/directions", { params: { query: { name } }, signal });
}

export function getDirection(directionId: string, signal?: AbortSignal) {
  return api.GET("/api/directions/{directionId}", { params: { path: { directionId } }, signal });
}

export function listStudentCandidates(signal?: AbortSignal) {
  return api.GET("/api/people/student-candidates", { signal });
}

export function listContributorCandidates(
  signal?: AbortSignal,
  query?: operations["listContributorCandidates"]["parameters"]["query"],
) {
  return api.GET("/api/people/contributor-candidates", { params: { query }, signal });
}
