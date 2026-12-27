import { beijingTime } from "../../lib/business-time";
import { useEffect, useRef, useState } from "react";
import { Alert, Card, Spinner, Text } from "@bixlab/mtone";
import { PageLink as Link } from "../../lib/page-link";
import { getJob, type Job } from "../jobs/queries";
import { StudentProfileCard } from "../people/StudentDirectory";
import { errorMessage } from "../../lib/api";

export function EvidenceJob({ jobId, subjectName }: { jobId: string; subjectName: (id: string) => string | undefined }) {
  const [job, setJob] = useState<Job>();
  const [error, setError] = useState("");
  const [expired, setExpired] = useState(false);
  const resultPanel = useRef<HTMLElement>(null);

  useEffect(() => {
    resultPanel.current?.focus();
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    let timer: number | undefined;

    async function poll() {
      try {
        const result = await getJob(jobId, signal);
        if (signal.aborted) return;
        if (!result.data || result.data.kind !== "evidence") {
          setJob(undefined);
          setError(errorMessage(result.error, "无法读取佐证作业"));
          if (result.response.status >= 500) timer = window.setTimeout(poll, 5000);
          return;
        }
        setError("");
        setJob(result.data);
        if (result.data.status === "queued" || result.data.status === "running") timer = window.setTimeout(poll, 1500);
      } catch {
        if (signal.aborted) return;
        setJob(undefined);
        setError("无法读取佐证作业，正在重试");
        timer = window.setTimeout(poll, 5000);
      }
    }

    void poll();
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [jobId]);

  const expiry = job?.resultExpiresAt;
  useEffect(() => {
    if (!expiry) return;
    const deadline = Date.parse(expiry);
    let timer: number | undefined;
    function checkExpiry() {
      const remaining = deadline - Date.now();
      if (remaining > 0) timer = window.setTimeout(checkExpiry, Math.min(remaining, 2_147_483_647));
      else setExpired(true);
    }
    checkExpiry();
    return () => window.clearTimeout(timer);
  }, [expiry]);

  const name = job?.subjectId ? subjectName(job.subjectId) : undefined;
  return (
    <section ref={resultPanel} tabIndex={-1} aria-label="生成结果">
      <Card
        title={
          job?.subjectId && name ? (
            <>
              生成结果 · <StudentProfileCard personId={job.subjectId} name={name} />
            </>
          ) : (
            "生成结果"
          )
        }
      >
        {error ? <Alert tone="error" title={error} /> : !job ? <Spinner label="加载佐证作业" /> : (
          <div className="lt-stack lt-stack--sm" role="status">
            {job.status === "queued" && <Text>已排队</Text>}
            {job.status === "running" && <Text>生成中</Text>}
            {job.status === "failed" && <Alert tone="error" title={errorMessage(job.error, "佐证生成失败")} />}
            {job.status === "succeeded" && (
              expiry && !expired && Date.parse(expiry) > Date.now() ? (
                <div className="lt-row">
                  <Link href={`/api/jobs/${jobId}/download`}>下载 PDF</Link>
                  <Text muted>有效至 {beijingTime(expiry, true)}</Text>
                </div>
              ) : <Alert tone="warning" title="结果已过期，请重新生成" />
            )}
          </div>
        )}
      </Card>
    </section>
  );
}
