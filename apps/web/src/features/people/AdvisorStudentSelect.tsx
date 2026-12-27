import { useEffect, useMemo, useState } from "react";
import { Alert, Select, type SelectSingleProps } from "@bixlab/mtone";
import type { components } from "@labtrack/api-client";
import { errorMessage } from "../../lib/api";
import { contributorOptions } from "./contributor-options";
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

  const options = useMemo(() => contributorOptions(people), [people]);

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
