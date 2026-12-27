import { PageLink as Link } from "../../lib/page-link";
import { beijingTime } from "../../lib/business-time";
import { Fragment, useCallback, useEffect, useState, type ReactNode } from "react";
import { Alert, Button, Card, DataList, Form, Input, PropertyItem, PropertyList, Select, Spinner, Tag, Upload, useToast } from "@bixlab/mtone";
import type { components } from "@labtrack/api-client";
import { api, errorMessage, originHeader, replaceOwnedFile, uploadOwnedFile } from "../../lib/api";
import { useRoute } from "../../lib/navigation";
import { listTopics, type Topic } from "../topics/queries";
import { StudentProfileCard } from "./StudentDirectory";

type RecordView = components["schemas"]["Record"];
const outcomes = { pending: "待审", approved: "已批准", rejected: "已驳回", withdrawn: "已撤回", direct: "直接维护" };
type Command = "request" | "withdraw" | "approved" | "rejected" | "set_title";

function adoptionOptions(topics: Topic[], currentId: string | null | undefined) {
  const candidates = topics.filter((topic) => topic.id !== currentId);
  const titleCounts = new Map<string, number>();
  for (const { title } of candidates) titleCounts.set(title, (titleCounts.get(title) ?? 0) + 1);
  return candidates.map((topic) => {
    if (titleCounts.get(topic.title) === 1) return { value: topic.id, label: topic.title };
    const context = Array.from((topic.goal ?? topic.expected ?? "").replace(/\s+/g, " ").trim());
    const summary = context.length > 36 ? `${context.slice(0, 36).join("")}…` : context.join("");
    const state = topic.state === "paused" ? "已暂停" : "进行中";
    const label = [topic.title, state, summary, topic.id].filter(Boolean).join(" · ");
    return { value: topic.id, label };
  });
}

export function ThesisRecord({ personId, revision = 0 }: { personId: string; revision?: number }) {
  const { hash } = useRoute();
  const [record, setRecord] = useState<RecordView>();
  const [title, setTitle] = useState("");
  const [note, setNote] = useState("");
  const [mainTopicId, setMainTopicId] = useState<string>();
  const [topicOptions, setTopicOptions] = useState<Topic[]>();
  const [topicRevision, setTopicRevision] = useState(0);
  const [topicError, setTopicError] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const toast = useToast();

  const load = useCallback(async (signal?: AbortSignal) => {
    try {
      const response = await api.GET("/api/people/{personId}/thesis", { params: { path: { personId } }, signal });
      if (signal?.aborted) return;
      setRecord(response.data);
      if (!response.data) setError(errorMessage(response.error, "无法读取学位论文"));
    } catch {
      if (!signal?.aborted) setError("无法读取学位论文");
    }
  }, [personId]);
  useEffect(() => {
    const controller = new AbortController();
    setRecord(undefined);
    setMainTopicId(undefined);
    setError("");
    void load(controller.signal);
    return () => controller.abort();
  }, [load, revision]);

  const canSelectMainTopic = record?.actions.includes("select_main_topic");
  const loaded = Boolean(record);
  useEffect(() => {
    if (loaded && hash === "#thesis") document.getElementById("thesis")?.scrollIntoView({ block: "start" });
  }, [hash, loaded, personId]);

  const recordVersion = record?.version;
  useEffect(() => {
    setTopicOptions(undefined);
    setTopicError("");
    if (!canSelectMainTopic) return;
    const controller = new AbortController();
    const { signal } = controller;
    void listTopics(personId, signal).then(({ data, error }) => {
      if (signal.aborted) return;
      if (data) setTopicOptions(data.filter((topic) => topic.state === "active" || topic.state === "paused"));
      else setTopicError(errorMessage(error, "无法读取可承接的课题"));
    }).catch(() => {
      if (!signal.aborted) setTopicError("无法读取可承接的课题");
    });
    return () => controller.abort();
  }, [canSelectMainTopic, personId, recordVersion, topicRevision]);

  const candidates = adoptionOptions(topicOptions ?? [], record?.mainTopicId);
  function refreshCandidates() {
    setMainTopicId(undefined);
    setTopicOptions(undefined);
    setTopicRevision((current) => current + 1);
  }

  const pending = record?.history?.find((change) => change.outcome === "pending");
  async function submit(command: Command) {
    if (!record || busy) return;
    setBusy(true);
    setError("");
    const params = { path: { personId }, header: originHeader() };
    try {
      let result;
      if (command === "request") {
        result = await api.POST("/api/people/{personId}/thesis-requests", { params, body: { title } });
      } else if (command === "set_title") {
        result = await api.PUT("/api/people/{personId}/thesis-title", { params, body: { title, version: record.version, note, mainTopicId } });
      } else {
        if (!pending) return;
        const decisionParams = { ...params, path: { personId, requestId: pending.id } };
        result = command === "withdraw"
          ? await api.POST("/api/people/{personId}/thesis-requests/{requestId}/withdraw", { params: decisionParams })
          : await api.POST("/api/people/{personId}/thesis-requests/{requestId}/decision", {
            params: decisionParams,
            body: { outcome: command, note, mainTopicId: command === "approved" ? mainTopicId : undefined },
          });
      }
      if (result.data) {
        setRecord(result.data);
        setTitle("");
        setNote("");
        setMainTopicId(undefined);
        toast.success({ title: command === "request" ? "题目申请已提交" : "题目记录已更新" });
      } else {
        setError(errorMessage(result.error));
        if (canSelectMainTopic) refreshCandidates();
        await load();
      }
    } catch {
      setError("题目操作失败，请重试");
      if (canSelectMainTopic) refreshCandidates();
    } finally {
      setBusy(false);
    }
  }

  const can = (action: RecordView["actions"][number]) => record?.actions.includes(action);
  return <Card id="thesis" title="学位论文">
    <div className="lt-stack">
      {error && <Alert tone="error" title={error} />}
      {!record ? !error && <Spinner label="加载学位论文" /> : <>
        <PropertyList>
          <PropertyItem label="生效题目">{record.currentTitle ?? "尚未录入"}</PropertyItem>
          {record.mainTopicId && <PropertyItem label="主课题"><Link href={`/topics/${record.mainTopicId}`}>查看主课题</Link></PropertyItem>}
          <PropertyItem label="定稿">{record.finalFile ? <a href={`/api/files/${record.finalFile.id}`}>{record.finalFile.filename}</a> : "尚未归档"}</PropertyItem>
        </PropertyList>
        {can("write_final") && <Upload accept=".pdf,application/pdf" upload={async (file, ctx) => {
          const meta = record.finalFile
            ? await replaceOwnedFile("thesis", personId, "final", record.finalFile.id, file, ctx.signal)
            : await uploadOwnedFile("thesis", personId, "final", file, ctx.signal);
          await load();
          toast.success({ title: "定稿已归档" });
          return meta;
        }}><Button variant="outline">{record.finalFile ? "更换定稿 PDF" : "归档定稿 PDF"}</Button></Upload>}
        {(can("request") || can("set_title")) && <Form.Item label="新题目" required>
          <Input value={title} maxLength={300} disabled={busy} onChange={(e) => setTitle(e.target.value)} />
        </Form.Item>}
        {pending && <PropertyList><PropertyItem label="待审题目">{pending.proposedTitle}</PropertyItem></PropertyList>}
        {canSelectMainTopic && topicError && <Alert tone="error" title={topicError} />}
        {canSelectMainTopic && candidates.length > 0 && <Form.Item label="承接主课题">
          <Select
            label="承接主课题" value={mainTopicId ?? "current"} disabled={busy}
            options={[
              { value: "current", label: record.mainTopicId ? "沿用当前主课题" : "建立主课题" },
              ...candidates,
            ]}
            onValueChange={(id) => setMainTopicId(id && id !== "current" ? id : undefined)}
          />
        </Form.Item>}
        {(can("set_title") || can("decide")) && <Form.Item label="意见（选填）">
          <Input value={note} maxLength={1000} disabled={busy} onChange={(e) => setNote(e.target.value)} />
        </Form.Item>}
        <div className="lt-row">
          {can("request") && <Button disabled={busy || !title.trim()} onClick={() => void submit("request")}>提交题目申请</Button>}
          {can("set_title") && <Button disabled={busy || !title.trim()} onClick={() => void submit("set_title")}>直接保存题目</Button>}
          {can("withdraw") && <Button disabled={busy} onClick={() => void submit("withdraw")}>撤回申请</Button>}
          {can("decide") && <>
            <Button disabled={busy} variant="solid" tone="accent" onClick={() => void submit("approved")}>批准题目</Button>
            <Button disabled={busy} onClick={() => void submit("rejected")}>驳回题目</Button>
          </>}
        </div>
        {record.history && record.history.length > 0 && (
          <DataList
            aria-label="题目历史"
            items={record.history}
            getKey={(row) => row.id}
            getLabel={(row) => row.proposedTitle}
            renderItem={(row) => {
              const parts: ReactNode[] = [];
              if (row.previousTitle) parts.push(`原题目：${row.previousTitle}`);
              parts.push(
                <Fragment key="requested">
                  <StudentProfileCard personId={row.requestedBy.id} name={row.requestedBy.name} />
                  {` · ${beijingTime(row.createdAt, true)}`}
                </Fragment>,
              );
              if (row.decidedBy && row.decidedAt) {
                parts.push(
                  <Fragment key="decided">
                    {`${outcomes[row.outcome]}：`}
                    <StudentProfileCard personId={row.decidedBy.id} name={row.decidedBy.name} />
                    {` · ${beijingTime(row.decidedAt, true)}`}
                  </Fragment>,
                );
              }
              if (row.note) parts.push(row.note);
              return (
                <DataList.Item
                  title={row.proposedTitle}
                  description={parts.map((part, index) => (
                    <Fragment key={index}>
                      {index > 0 && " ｜ "}
                      {part}
                    </Fragment>
                  ))}
                  trailing={<Tag>{outcomes[row.outcome]}</Tag>}
                />
              );
            }}
          />
        )}
      </>}
    </div>
  </Card>;
}
