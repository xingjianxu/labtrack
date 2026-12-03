import type { operations } from "@labtrack/api-client";
import { api } from "../../lib/api";

type DirectoryQuery = operations["listWikiPages"]["parameters"]["query"];
type PageQuery = operations["getWikiPage"]["parameters"]["query"];

export function listWikiPages(query?: DirectoryQuery, signal?: AbortSignal) {
  return api.GET("/api/wiki/pages", { params: { query }, signal });
}

export function getWikiPage(pageId: string, options: { query?: PageQuery; signal?: AbortSignal } = {}) {
  return api.GET("/api/wiki/pages/{pageId}", {
    params: { path: { pageId }, query: options.query },
    signal: options.signal,
  });
}
