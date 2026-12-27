import type { components } from "@labtrack/api-client";
import { KIND_LABELS } from "../../lib/api";

type Candidate = components["schemas"]["ContributorCandidate"];

export function contributorOptions(people: readonly Candidate[] = []) {
  const nameCounts = new Map<string, number>();
  for (const { name } of people) nameCounts.set(name, (nameCounts.get(name) ?? 0) + 1);

  const choicesByLabel = new Map<string, string[]>();
  const choices = people.map(({ id, name, kind, affiliation, advisorName, enrollmentYear }) => {
    const context = [
      KIND_LABELS[kind],
      advisorName && `导师 ${advisorName}`,
      enrollmentYear && `${enrollmentYear}级`,
      affiliation,
    ].filter(Boolean).join(" · ");
    const label = nameCounts.get(name) === 1 ? name : `${name}（${context}）`;
    const ids = choicesByLabel.get(label) ?? [];
    ids.push(id);
    choicesByLabel.set(label, ids);
    return { id, label };
  });

  return choices.map(({ id, label }) => {
    const peers = choicesByLabel.get(label)!;
    if (peers.length === 1) return { value: id, label };
    // Extend the visible prefix only when another identical label shares it.
    let length = 6;
    while (peers.some((other) => other !== id && other.startsWith(id.slice(0, length)))) length++;
    return { value: id, label: `${label} · ${id.slice(0, length)}` };
  });
}
