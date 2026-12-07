import type { components, paths } from "@labtrack/api-client";
import { api } from "../../lib/api";

export type Project = components["schemas"]["Project"];
export type ProjectDetail = components["schemas"]["ProjectDetail"];
export type ProjectQuery = NonNullable<paths["/api/projects"]["get"]["parameters"]["query"]>;
export type PersonAchievements = components["schemas"]["PersonAchievements"];

export function listProjects({ signal, ...query }: ProjectQuery & { signal?: AbortSignal } = {}) {
  return api.GET("/api/projects", { params: { query }, signal });
}

export function getProject(projectId: string, signal?: AbortSignal) {
  return api.GET("/api/projects/{projectId}", { params: { path: { projectId } }, signal });
}

export function getPersonAchievements(personId: string, signal?: AbortSignal) {
  return api.GET("/api/people/{personId}/achievements", { params: { path: { personId } }, signal });
}
