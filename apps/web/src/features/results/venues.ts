import { useEffect, useState } from "react";
import type { components } from "@labtrack/api-client";
import { api, errorMessage, type ActorInfo } from "../../api";

export type Venue = components["schemas"]["Venue"];
export type VenueKind = Venue["kind"];
export type VenueDetail = components["schemas"]["VenueDetail"];
export type Edition = components["schemas"]["Edition"];

export const venueKindLabels: Record<VenueKind, string> = {
  journal: "期刊",
  conference: "会议系列",
};

export const venueKindOptions = Object.entries(venueKindLabels).map(([value, label]) => ({ value, label }));

export function canManageVenues(actor?: ActorInfo) {
  return Boolean(
    actor?.inGroup && (actor.kind === "advisor" || actor.roles.includes("admin") || actor.roles.includes("secretary")),
  );
}

export function useVenueList(kind?: VenueKind, q?: string) {
  const [data, setData] = useState<Venue[]>();
  const [error, setError] = useState("");

  useEffect(() => {
    const controller = new AbortController();
    setData(undefined);
    setError("");
    void api.GET("/api/venues", {
      params: { query: { kind, q } },
      signal: controller.signal,
    }).then((result) => {
      if (controller.signal.aborted) return;
      if (result.data) setData(result.data);
      else setError(errorMessage(result.error, "无法读取发表载体"));
    }).catch(() => {
      if (!controller.signal.aborted) setError("无法读取发表载体");
    });
    return () => controller.abort();
  }, [kind, q]);

  return { data, error };
}

export function useVenueDetail(venueId: string | null, revision = 0) {
  const [data, setData] = useState<VenueDetail>();
  const [error, setError] = useState("");

  useEffect(() => {
    setError("");
    if (!venueId) return;
    const controller = new AbortController();
    void api.GET("/api/venues/{venueId}", {
      params: { path: { venueId } },
      signal: controller.signal,
    }).then((result) => {
      if (controller.signal.aborted) return;
      if (result.data) setData(result.data);
      else {
        setData(undefined);
        setError(errorMessage(result.error, "无法读取发表载体"));
      }
    }).catch(() => {
      if (controller.signal.aborted) return;
      setData(undefined);
      setError("无法读取发表载体");
    });
    return () => controller.abort();
  }, [venueId, revision]);

  return { data: data?.id === venueId ? data : undefined, error };
}
