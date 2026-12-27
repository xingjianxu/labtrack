import { useEffect, useRef, useState } from "react";
import { Alert, Button, Dialog, Form, InlineList, Link, Select, Spinner, Text, Title, useToast } from "@bixlab/mtone";
import { createLink } from "@tanstack/react-router";
import type { components } from "@labtrack/api-client";
import { history, navigate } from "../../lib/navigation";
import { api, errorMessage, originHeader } from "../../lib/api";
import { StudentProfileCard } from "../people/StudentDirectory";
import { taskTopicOptions, type Task, useTaskTopics } from "./TaskFields";

type Scope = components["schemas"]["ScopePreview"];
type Request = components["schemas"]["TaskTopicRequest"];
type Decision = components["schemas"]["TaskTopicRequestDecision"]["decision"];
type TransferTask = Pick<Task, "id" | "title" | "topicId">;
type DecisionRequest = Pick<Request, "id" | "topicTitle" | "tasks"> & { scope?: Scope; error?: string };

const RouteLink = createLink(Link);
const resultLabels = { approve: "任务已转入协作课题", reject: "已拒绝申请", cancel: "已取消申请" };

function previewRequest(id: string) {
  return api.POST("/api/task-topic-requests/{id}/preview", {
    params: { path: { id }, header: originHeader() },
  });
}

export function TopicTransfer({ tasks, advisor, initialTopicId, close, onChanged }: {
  tasks: TransferTask[];
  advisor: boolean;
  initialTopicId?: string;
  close: () => void;
  onChanged: () => void;
}) {
  const toast = useToast();
  const topics = useTaskTopics(true);
  const [topicId, setTopicId] = useState(initialTopicId ?? null);
  const [created, setCreated] = useState<DecisionRequest>();
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const targets = (topics?.topics ?? []).filter((topic) => topic.state === "active" && topic.hasCollaborators
    && tasks.every((task) => task.topicId !== topic.id));
  const target = targets.find((topic) => topic.id === topicId);

  async function submit() {
    if (!target || saving) return;
    setSaving(true);
    setError("");
    try {
      const result = await api.POST("/api/task-topic-requests", {
        params: { header: originHeader() },
        body: { taskIds: tasks.map((task) => task.id), topicId: target.id },
      });
      if (!result.data) throw new Error(errorMessage(result.error, "无法发起转入申请"));
      if (!advisor) {
        toast.success({ title: "已提交任务转入申请" });
        close();
        onChanged();
        return;
      }
      const id = result.data.id;
      const current = { id, topicTitle: target.title, tasks };
      onChanged();
      try {
        const response = await previewRequest(id);
        if (!response.data) throw new Error(errorMessage(response.error, "无法预览任务转入"));
        setCreated({ ...current, scope: response.data });
      } catch (failure) {
        setCreated({ ...current, error: errorMessage(failure, "无法预览任务转入") });
      }
    } catch (failure) {
      setError(errorMessage(failure, "无法发起转入申请"));
    } finally {
      setSaving(false);
    }
  }

  if (created && !saving) return <TransferDecision key={created.id} request={created} advisor
    close={close} onChanged={onChanged} />;

  return <Dialog open title="转入协作课题" onOpenChange={(open) => { if (!open && !saving) close(); }}
    footer={<div className="lt-row">
      <Button variant="ghost" disabled={saving} onClick={close}>取消</Button>
      <Button tone="accent" disabled={!target} loading={saving} onClick={() => void submit()}>
        {advisor ? "预览" : "提交申请"}
      </Button>
    </div>}>
    <div className="lt-stack">
      {(error || topics?.error) && <Alert tone="error" title={error || topics?.error} />}
      <Form.Item label="目标课题" required>
        <Select label="目标课题" placeholder="选择课题" searchable options={taskTopicOptions(targets)}
          value={topicId} disabled={saving || !topics?.topics} onValueChange={setTopicId} />
      </Form.Item>
      {topics?.topics && targets.length === 0 && <Text>暂无可转入的课题</Text>}
      {tasks.length > 1 && <ul aria-label="选定任务">
        {tasks.map((task) => <li key={task.id}>{task.title}</li>)}
      </ul>}
    </div>
  </Dialog>;
}

export function TopicTransferRequests({ advisor, personId, taskId, requestId, revision, onChanged }: {
  advisor: boolean;
  personId: string;
  taskId?: string;
  requestId?: string;
  revision: number;
  onChanged: () => void;
}) {
  const [result, setResult] = useState<{ id?: string; requests: Request[] }>();
  const requests = result?.id === requestId ? result?.requests ?? [] : [];
  const section = useRef<HTMLElement>(null);
  const [selected, setSelected] = useState<DecisionRequest>();
  const [error, setError] = useState("");
  const [loading, setLoading] = useState("");

  useEffect(() => {
    const controller = new AbortController();
    void api.GET("/api/task-topic-requests", { params: { query: { requestId } }, signal: controller.signal }).then(({ data, error }) => {
      if (controller.signal.aborted) return;
      setResult({ id: requestId, requests: data ?? [] });
      setError(data ? "" : errorMessage(error, "无法读取任务转入申请"));
    }).catch(() => {
      if (!controller.signal.aborted) {
        setResult({ id: requestId, requests: [] });
        setError("无法读取任务转入申请");
      }
    });
    return () => controller.abort();
  }, [personId, requestId, revision]);

  useEffect(() => {
    if (requestId && result?.id === requestId) {
      section.current?.scrollIntoView({ block: "nearest" });
      section.current?.focus({ preventScroll: true });
    }
  }, [requestId, result]);

  async function open(request: Request) {
    const current = { id: request.id, topicTitle: request.topicTitle, tasks: request.tasks };
    if (!advisor) {
      setSelected(current);
      return;
    }
    setLoading(request.id);
    try {
      const result = await previewRequest(request.id);
      if (!result.data) throw new Error(errorMessage(result.error, "无法预览任务转入"));
      setSelected({ ...current, scope: result.data });
    } catch (failure) {
      setSelected({ ...current, error: errorMessage(failure, "无法预览任务转入") });
    } finally {
      setLoading("");
    }
  }

  const visible = taskId ? requests.filter((request) => request.taskIds.includes(taskId)) : requests;
  if (!visible.length && !error && !requestId) return null;
  return <section className="lt-stack lt-task-list" aria-label="任务转入申请" tabIndex={requestId ? -1 : undefined} ref={section}>
    {requestId && advisor && <Button size="sm" variant="ghost" onClick={() => {
      if (history.location.state.taskTransferFromBoard === requestId && history.canGoBack()) history.back();
      else navigate("/research");
    }}>返回科研工作台</Button>}
    {requestId && result?.id !== requestId && <Spinner label="加载任务转入申请" />}
    {requestId && result?.id === requestId && !visible.length && !error &&
      <Alert tone="info" title="该申请已处理或当前无法查看" />}
    <Title level={3}>任务转入申请</Title>
    {error && <Alert tone="error" title={error} />}
    <ul className="lt-stack">
      {visible.map((request) => <li key={request.id}>
        <div className="lt-row">
          <RouteLink to="/topics/$topicId" params={{ topicId: request.topicId }}>{request.topicTitle}</RouteLink>
          {!taskId && <InlineList>{request.tasks.map((task) =>
            <RouteLink key={task.id} to="/tasks/$taskId" params={{ taskId: task.id }}>{task.title}</RouteLink>)}</InlineList>}
          <Button variant="outline" disabled={Boolean(loading)} loading={loading === request.id}
            onClick={() => void open(request)}>{advisor ? "预览" : "取消申请"}</Button>
        </div>
      </li>)}
    </ul>
    {selected && <TransferDecision key={selected.id} request={selected} advisor={advisor}
      close={() => setSelected(undefined)} onChanged={onChanged} />}
  </section>;
}

function TransferDecision({ request, advisor, close, onChanged }: {
  request: DecisionRequest;
  advisor: boolean;
  close: () => void;
  onChanged: () => void;
}) {
  const toast = useToast();
  const [scope, setScope] = useState(request.scope);
  const [error, setError] = useState(request.error ?? "");
  const [saving, setSaving] = useState(false);

  async function run(decision?: Decision) {
    if (saving) return;
    setSaving(true);
    setError("");
    try {
      if (!decision) {
        const result = await previewRequest(request.id);
        if (!result.data) throw new Error(errorMessage(result.error, "无法预览任务转入"));
        setScope(result.data);
        return;
      }
      const result = await api.POST("/api/task-topic-requests/{id}/decision", {
        params: { path: { id: request.id }, header: originHeader() },
        body: { decision, scopeVersion: decision === "approve" ? scope?.scopeVersion : undefined },
      });
      if (result.error?.code === "STALE_VERSION") {
        setScope(undefined);
        throw new Error("范围已更新，请重新预览");
      }
      if (!result.data) throw new Error(errorMessage(result.error, "无法处理任务转入申请"));
      toast.success({ title: resultLabels[decision] });
      close();
      onChanged();
    } catch (failure) {
      setError(errorMessage(failure, "无法处理任务转入申请"));
    } finally {
      setSaving(false);
    }
  }

  return <Dialog open title={advisor ? "任务转入预览" : "取消任务转入申请"}
    onOpenChange={(open) => { if (!open && !saving) close(); }} footer={<div className="lt-row">
      <Button variant="ghost" disabled={saving} onClick={close}>关闭</Button>
      <Button variant="outline" disabled={saving} onClick={() => void run("cancel")}>取消申请</Button>
      {advisor && <>
        <Button variant="outline" disabled={saving} onClick={() => void run("reject")}>拒绝申请</Button>
        <Button tone="accent" loading={saving} onClick={() => void run(scope ? "approve" : undefined)}>
          {scope ? "确认转入" : "重新预览"}
        </Button>
      </>}
    </div>}>
    <div className="lt-stack">
      <Text strong>{scope?.topicTitle ?? request.topicTitle}</Text>
      {error && <Alert tone="error" title={error} />}
      {!scope && <ul aria-label="申请包含的任务">
        {request.tasks.map((task) => <li key={task.id}>{task.title}</li>)}
      </ul>}
      {scope && <>
        <Text strong>确认后可访问的成员</Text>
        <InlineList aria-label="接收成员">
          {scope.members.map((member) => <StudentProfileCard key={member.id} personId={member.id} name={member.name} />)}
        </InlineList>
        {scope.inactiveMembers.length > 0 && <>
          <Text strong>资格恢复后可访问</Text>
          <InlineList aria-label="资格恢复后可访问的成员">
            {scope.inactiveMembers.map((member) => <StudentProfileCard key={member.id} personId={member.id} name={member.name} />)}
          </InlineList>
        </>}
        <Text>{scope.logCount} 条日志 · {scope.logVersionCount} 份日志版本 · {scope.attachmentCount} 份附件</Text>
        <ul aria-label="转入任务">
          {scope.tasks.map((task) => <li key={task.id}>{task.title} · v{task.version}</li>)}
        </ul>
      </>}
    </div>
  </Dialog>;
}
