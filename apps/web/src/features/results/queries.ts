import type { components } from "@labtrack/api-client";
import { api } from "../../lib/api";

export type Project = components["schemas"]["Project"];
export type ProjectDetail = components["schemas"]["ProjectDetail"];

export function listProjects({ q, signal }: { q?: string; signal?: AbortSignal } = {}) {
  return api.GET("/api/projects", { params: { query: { q } }, signal });
}

export function getProject(projectId: string, signal?: AbortSignal) {
  return api.GET("/api/projects/{projectId}", { params: { path: { projectId } }, signal });
}
