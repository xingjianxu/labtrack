import type { components, operations } from "@labtrack/api-client";
import { api } from "../../lib/api";

export type MeetingSummary = components["schemas"]["MeetingSummary"];
export type MeetingDetail = components["schemas"]["MeetingDetail"];
export type MeetingStats = components["schemas"]["MeetingStats"];
export type PresentationDetail = components["schemas"]["PresentationDetail"];
export type PresentationQa = components["schemas"]["PresentationQa"];
export type AdvisorNote = components["schemas"]["AdvisorNote"];

type MeetingStatsQuery = NonNullable<operations["getMeetingStats"]["parameters"]["query"]>;

export function listMeetings(signal?: AbortSignal) {
  return api.GET("/api/meetings", { signal });
}

export function getMeeting(meetingId: string) {
  return api.GET("/api/meetings/{meetingId}", { params: { path: { meetingId } } });
}

export function getPresentation(presentationId: string) {
  return api.GET("/api/presentations/{presentationId}", { params: { path: { presentationId } } });
}

export function listAdvisorNotes(presentationId: string) {
  return api.GET("/api/presentations/{presentationId}/advisor-notes", {
    params: { path: { presentationId } },
  });
}

export function getMeetingStats(query: MeetingStatsQuery, signal?: AbortSignal) {
  return api.GET("/api/meeting-stats", { params: { query }, signal });
}
