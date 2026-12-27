import { api } from "../../lib/api";

export function getSession(signal: AbortSignal) {
  return api.GET("/api/session", { signal });
}
