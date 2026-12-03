import { api } from "../../lib/api";

export function getSession() {
  return api.GET("/api/session");
}
