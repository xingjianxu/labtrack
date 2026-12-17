import type { components, operations } from "@labtrack/api-client";
import { api, originHeader } from "../../lib/api";

export type Topic = components["schemas"]["Topic"];
export type TopicDetail = components["schemas"]["TopicDetail"];
export type TopicDecision = components["schemas"]["TopicDecision"];
export type TopicDraft = operations["createTopic"]["requestBody"]["content"]["application/json"];

export function listTopics(ownerId?: string, signal?: AbortSignal) {
  return api.GET("/api/topics", { params: { query: { ownerId } }, signal });
}

export function getTopic(topicId: string, signal?: AbortSignal) {
  return api.GET("/api/topics/{topicId}", { params: { path: { topicId } }, signal });
}

export function createTopic(body: TopicDraft) {
  return api.POST("/api/topics", { params: { header: originHeader() }, body });
}

export function updateTopic(topicId: string, body: operations["updateTopic"]["requestBody"]["content"]["application/json"]) {
  return api.PATCH("/api/topics/{topicId}", {
    params: { path: { topicId }, header: originHeader() },
    body,
  });
}

export function decideTopic(topicId: string, body: operations["decideTopic"]["requestBody"]["content"]["application/json"]) {
  return api.POST("/api/topics/{topicId}/decision", {
    params: { path: { topicId }, header: originHeader() },
    body,
  });
}
