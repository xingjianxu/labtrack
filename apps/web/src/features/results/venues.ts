import { useEffect, useState } from "react";
import type { components } from "@labtrack/api-client";
import { api, errorMessage } from "../../lib/api";

export type Venue = components["schemas"]["Venue"];
export type VenueKind = Venue["kind"];
export type VenueListItem = components["schemas"]["VenueListItem"];
export type VenueDetail = components["schemas"]["VenueDetail"];
export type Edition = components["schemas"]["Edition"];
export type JournalLevel = components["schemas"]["JournalLevel"];
export type ConferenceLevel = components["schemas"]["ConferenceLevel"];

export const venueKindLabels: Record<VenueKind, string> = {
  journal: "期刊",
  conference: "会议",
};

export const journalLevelLabels: Record<JournalLevel, string> = {
  CCF_A: "CCF-A",
  CCF_B: "CCF-B",
  CCF_C: "CCF-C",
  SCI_I: "SCI I",
  SCI_II: "SCI II",
  SCI_III: "SCI III",
  SCI_IV: "SCI IV",
  CSCD_CORE: "CSCD核心",
  CSCD_EXTEND: "CSCD扩展",
  CORE: "北大核心",
  EI: "EI期刊",
  OTHER: "其他",
};

export const journalLevelOptions = (Object.keys(journalLevelLabels) as JournalLevel[])
  .map((value) => ({ value, label: journalLevelLabels[value] }));

export const conferenceLevelLabels: Record<ConferenceLevel, string> = {
  ccf_a: "CCF-A",
  ccf_b: "CCF-B",
  ccf_c: "CCF-C",
  other: "其他",
};

export const conferenceLevelOptions = (Object.keys(conferenceLevelLabels) as ConferenceLevel[])
  .map((value) => ({ value, label: conferenceLevelLabels[value] }));

export function useVenueList(kind?: VenueKind, q?: string) {
  const [result, setResult] = useState<{
    kind?: VenueKind;
    q?: string;
    data?: VenueListItem[];
    error?: string;
  }>();

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    setResult(undefined);
    void api.GET("/api/venues", {
      params: {
        query: {
          kind,
          q,
          includeJournalSummary: kind === "journal" ? true : undefined,
          includeConferenceSummary: kind === "conference" ? true : undefined,
        },
      },
      signal,
    }).then((response) => {
      if (signal.aborted) return;
      if (response.data) setResult({ kind, q, data: response.data });
      else setResult({ kind, q, error: errorMessage(response.error, "无法读取发表刊物") });
    }).catch(() => {
      if (!signal.aborted) setResult({ kind, q, error: "无法读取发表刊物" });
    });
    return () => controller.abort();
  }, [kind, q]);

  const matched = result && result.kind === kind && result.q === q ? result : undefined;
  return { data: matched?.data, error: matched?.error ?? "", loading: !matched };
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
        setError(errorMessage(result.error, "无法读取发表刊物"));
      }
    }).catch(() => {
      if (controller.signal.aborted) return;
      setData(undefined);
      setError("无法读取发表刊物");
    });
    return () => controller.abort();
  }, [venueId, revision]);

  return { data: data?.id === venueId ? data : undefined, error };
}
