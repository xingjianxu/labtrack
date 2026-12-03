import type { components } from "@labtrack/api-client";
import { api } from "../../lib/api";

export type Job = components["schemas"]["Job"];

export function getJob(jobId: string, signal: AbortSignal) {
  return api.GET("/api/jobs/{jobId}", { params: { path: { jobId } }, signal });
}
