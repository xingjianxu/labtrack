import type { components } from "@labtrack/api-client";

export type PresentationKind = components["schemas"]["PresentationKind"];

export const PRESENTATION_KIND_LABELS: Record<PresentationKind, string> = {
  work: "工作汇报",
  literature: "文献汇报",
};
