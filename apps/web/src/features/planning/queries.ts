import type { components, operations } from "@labtrack/api-client";
import { api, originHeader } from "../../lib/api";

export type WeekItem = components["schemas"]["WeekItem"];
export type WeekTarget = { studentId: string; weekStart: string };
type CreateItem = operations["createWeeklyItem"]["requestBody"]["content"]["application/json"];
type UpdateItem = operations["updateWeeklyItem"]["requestBody"]["content"]["application/json"];
type CarryItem = operations["carryWeeklyItem"]["requestBody"]["content"]["application/json"];

export function listWeeklyItems(query: WeekTarget, signal: AbortSignal) {
  return api.GET("/api/weekly-items", { params: { query }, signal });
}

export function createWeeklyItem(body: CreateItem) {
  return api.POST("/api/weekly-items", { params: { header: originHeader() }, body });
}

export function updateWeeklyItem(itemId: string, body: UpdateItem) {
  return api.PATCH("/api/weekly-items/{itemId}", {
    params: { path: { itemId }, header: originHeader() }, body,
  });
}

export function carryWeeklyItem(itemId: string, body: CarryItem) {
  return api.POST("/api/weekly-items/{itemId}/carry", {
    params: { path: { itemId }, header: originHeader() }, body,
  });
}

function parseDate(value: unknown) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith("0000")) return;
  const date = new Date(`${value}T00:00:00Z`);
  if (Number.isFinite(date.valueOf()) && date.toISOString().slice(0, 10) === value) return date;
}

export function shiftPlanDate(value: string, days: number) {
  const date = parseDate(value);
  if (!date) return;
  date.setUTCDate(date.getUTCDate() + days);
  if (date.getUTCFullYear() >= 1 && date.getUTCFullYear() <= 9999) return date.toISOString().slice(0, 10);
}

export function planWeek(value: unknown) {
  const date = parseDate(value);
  if (typeof value === "string" && date) return shiftPlanDate(value, -((date.getUTCDay() + 6) % 7));
}

export function thisPlanWeek() {
  const parts = new Intl.DateTimeFormat("en", {
    timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit", day: "2-digit",
  }).formatToParts();
  const year = parts.find((part) => part.type === "year")?.value;
  const month = parts.find((part) => part.type === "month")?.value;
  const day = parts.find((part) => part.type === "day")?.value;
  return planWeek(`${year}-${month}-${day}`)!;
}
