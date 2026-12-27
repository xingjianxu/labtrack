import type { components } from "@labtrack/api-client";
import { api, originHeader } from "../../lib/api";
import { planWeek } from "../planning/queries";

export type Report = components["schemas"]["WeeklyReport"];
export type ReportList = components["schemas"]["WeeklyReportList"];
export type ReportWrite = components["schemas"]["WeeklyReportWrite"];
export type ProgressInput = components["schemas"]["WeeklyProgressInput"];
export type NextPlan = components["schemas"]["WeeklyReportPlanInput"];
export type ReportTarget = { studentId: string; weekStart: string };

export type ReportReview = "unread" | "missing";

export function reportReview(value: unknown): ReportReview | undefined {
  return value === "unread" || value === "missing" ? value : undefined;
}

export function reportWeek(value: unknown) {
  const week = planWeek(value);
  return week === value ? week : undefined;
}

export function reportHref(studentId: string, weekStart: string, version?: number) {
  return `/reports/${studentId}/${weekStart}${version ? `?version=${version}` : ""}`;
}

export function listReports(weekStart: string | undefined, signal: AbortSignal, assignedMissing = false) {
  return api.GET("/api/reports", {
    params: { query: { weekStart, assignedMissing: assignedMissing || undefined } }, signal,
  });
}

export function getReport(path: ReportTarget, signal?: AbortSignal, version?: number) {
  return api.GET("/api/reports/{studentId}/{weekStart}", {
    params: { path, query: { version } }, signal,
  });
}

export function writeReport(path: ReportTarget, action: "save" | "submit" | "revise", body: ReportWrite) {
  const input = { params: { path, header: originHeader() }, body };
  if (action === "save") return api.PUT("/api/reports/{studentId}/{weekStart}", input);
  if (action === "submit") return api.POST("/api/reports/{studentId}/{weekStart}/submit", input);
  return api.POST("/api/reports/{studentId}/{weekStart}/revisions", input);
}
