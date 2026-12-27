import { useEffect, useState } from "react";
import type { components } from "@labtrack/api-client";
import {
  Alert, Button, Card, Form, Input, PageLayout, PropertyItem, PropertyList,
  Spinner, Tag, Timeline, useToast,
} from "@bixlab/mtone";
import { PageLink as Link } from "../../lib/page-link";
import { errorMessage } from "../../lib/api";
import { canUseMyResearch } from "../../lib/route-access";
import { useDetailBreadcrumb } from "../../layout/breadcrumbs";
import { useSession } from "../auth/session";
import { StudentProfileCard } from "../people/StudentDirectory";
import { TaskDialog } from "../tasks/TaskDialog";
import { TopicEditor, TopicState } from "./TopicsPage";
import { TopicTasks } from "./TopicTasks";
import { TopicMembers } from "./TopicMembers";
import { TopicResults } from "./TopicResults";
import { decideTopic, getTopic, updateTopic, type TopicDecision, type TopicDetail } from "./queries";

const decisionLabels: Record<TopicDecision, string> = {
  approve: "确认开展",
  request_revision: "退回补充",
  reject: "不采纳",
  resubmit: "重新提交",
  pause: "暂停课题",
  resume: "恢复课题",
  complete: "完成课题",
  terminate: "终止课题",
};

const timeFormat = new Intl.DateTimeFormat("zh-CN", {
  dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Shanghai",
});

export function TopicDetailPage({ topicId }: { topicId: string }) {
  const { session } = useSession();
  const toast = useToast();
  const [topic, setTopic] = useState<TopicDetail>();
  const [members, setMembers] = useState<components["schemas"]["PersonRef"][]>();
  const [error, setError] = useState("");
  const [revision, setRevision] = useState(0);
  const [edit, setEdit] = useState<TopicDetail>();
  const [decision, setDecision] = useState<{ action: TopicDecision; version: number }>();
  const [note, setNote] = useState("");

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    void getTopic(topicId, signal).then(({ data, error }) => {
      if (signal.aborted) return;
      setTopic(data);
      setError(data ? "" : errorMessage(error, "无法读取研究课题"));
    }).catch(() => {
      if (!signal.aborted) {
        setTopic(undefined);
        setError("无法读取研究课题");
      }
    });
    return () => controller.abort();
  }, [topicId, revision]);

  useDetailBreadcrumb(topic?.title);
  if (!topic) return error
    ? <Alert tone="error" title={error} />
    : <Spinner label="加载研究课题" />;

  const advisor = session?.effective.kind === "advisor";
  const ownTopic = session?.effective.personId === topic.ownerId;
  const thesisLink = session?.effective.personId === topic.ownerId
    ? "/profile#thesis"
    : `/people/${topic.ownerId}#thesis`;
  function saved(data: TopicDetail) {
    setTopic(data);
    setError("");
    toast.success({ title: "课题已更新" });
  }

  function handleFailure(status: number, error: unknown): never {
    if (status === 409) setRevision((current) => current + 1);
    throw new Error(errorMessage(error));
  }

  return <PageLayout title={topic.title} actions={
    <div className="lt-row">
      {canUseMyResearch(session) && <Link href="/my-research">我的科研</Link>}
      {topic.permissions.edit && <Button onClick={() => setEdit(topic)}>编辑课题</Button>}
      {topic.permissions.decisions.map((action) => <Button
        key={action} tone={action === "approve" || action === "resubmit" ? "accent" : undefined}
        onClick={() => {
          setNote("");
          setDecision({ action, version: topic.version });
        }}
      >{decisionLabels[action]}</Button>)}
    </div>
  }>
    <div className="lt-stack">
      <Card>
        <PropertyList>
          <PropertyItem label="负责人"><StudentProfileCard personId={topic.ownerId} name={topic.ownerName} /></PropertyItem>
          <PropertyItem label="状态"><TopicState state={topic.state} /></PropertyItem>
          {topic.mainFor && (advisor || ownTopic) && <PropertyItem label="主课题"><Link href={thesisLink}>查看学位论文</Link></PropertyItem>}
          {topic.goal && <PropertyItem label="研究目标"><span style={{ whiteSpace: "pre-wrap" }}>{topic.goal}</span></PropertyItem>}
          {topic.expected && <PropertyItem label="预期成果"><span style={{ whiteSpace: "pre-wrap" }}>{topic.expected}</span></PropertyItem>}
          {topic.dueDate && <PropertyItem label="计划完成日期">{topic.dueDate}</PropertyItem>}
        </PropertyList>
      </Card>
      <TopicMembers key={topic.id} topic={topic} advisor={advisor} members={members} setMembers={setMembers}
        onChanged={() => setRevision((current) => current + 1)} />
      <TopicTasks key={topic.id} topic={topic} members={members ?? []} />
      {topic.id === topicId && <TopicResults key={topicId} topicId={topicId} advisor={advisor} />}
      <Card title="状态历史">
        <Timeline items={topic.periods.slice().reverse().map((period) => ({
          time: timeFormat.format(new Date(period.startedAt)),
          title: <TopicState state={period.state} />,
          content: <>
            {period.note && <p style={{ whiteSpace: "pre-wrap" }}>{period.note}</p>}
            {period.endedAt && <Tag tone="neutral">至 {timeFormat.format(new Date(period.endedAt))}</Tag>}
          </>,
        }))} />
      </Card>
    </div>
    {edit && <TopicEditor topic={edit} title="编辑课题" submitLabel="保存" close={() => setEdit(undefined)}
      save={async ({ title, goal, expected, dueDate }) => {
        const result = await updateTopic(topicId, { version: edit.version, title: edit.mainFor ? undefined : title, goal, expected, dueDate });
        if (!result.data) return handleFailure(result.response.status, result.error);
        saved(result.data);
      }} />}
    {decision && <TaskDialog title={decisionLabels[decision.action]} submitLabel={decisionLabels[decision.action]}
      close={() => setDecision(undefined)}
      save={async () => {
        const result = await decideTopic(topicId, { ...decision, note });
        if (!result.data) return handleFailure(result.response.status, result.error);
        saved(result.data);
      }}>
      {(saving) => <Form.Item label="意见（选填）">
        <Input.TextArea aria-label="意见（选填）" maxLength={1000} value={note} disabled={saving}
          onChange={(event) => setNote(event.target.value)} />
      </Form.Item>}
    </TaskDialog>}
  </PageLayout>;
}
