import { useEffect, useMemo, useState } from "react";
import { Alert, Select, type SelectSingleProps } from "@bixlab/mtone";
import type { components } from "@labtrack/api-client";
import { errorMessage, KIND_LABELS } from "../../lib/api";
import { listContributorCandidates } from "./queries";

type Candidate = components["schemas"]["ContributorCandidate"];
type AdvisorStudentSelectProps = Pick<
  SelectSingleProps,
  "className" | "label" | "placeholder" | "value" | "onValueChange" | "clearable" | "disabled"
>;

export function AdvisorStudentSelect({
  label = "人员",
  placeholder = label,
  clearable = true,
  disabled,
  ...props
}: AdvisorStudentSelectProps) {
  const [people, setPeople] = useState<Candidate[]>();
  const [error, setError] = useState("");

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    void listContributorCandidates(signal, { scope: "advisors_and_students" })
      .then((response) => {
        if (signal.aborted) return;
        if (response.data) setPeople(response.data);
        else setError(errorMessage(response.error, "无法读取人员"));
      })
      .catch(() => {
        if (!signal.aborted) setError("无法读取人员");
      });
    return () => controller.abort();
  }, []);

  const options = useMemo(() => {
    const counts = new Map<string, number>();
    for (const { name } of people ?? []) counts.set(name, (counts.get(name) ?? 0) + 1);
    return (people ?? []).map(({ id, name, kind }) => ({
      value: id,
      label: counts.get(name) === 1 ? name : `${name}（${KIND_LABELS[kind]} · ${id.slice(0, 6)}）`,
    }));
  }, [people]);

  return (
    <>
      <Select
        {...props}
        label={label}
        placeholder={placeholder}
        options={options}
        disabled={disabled || !people}
        aria-busy={!people && !error}
        searchable
        clearable={clearable}
      />
      {error && <Alert tone="error" title={error} />}
    </>
  );
}
