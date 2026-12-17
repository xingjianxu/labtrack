import { useEffect, useState } from "react";
import { Alert, Button, Card, Dialog, Empty, Form, InlineList, Select, Spinner, Text, useToast } from "@bixlab/mtone";
import type { components, operations } from "@labtrack/api-client";
import { api, errorMessage, originHeader } from "../../lib/api";
import { listStudentCandidates } from "../people/queries";
import { StudentProfileCard } from "../people/StudentDirectory";
import type { Topic } from "./queries";

type Member = components["schemas"]["PersonRef"];
type ScopePreview = operations["previewTopicMembers"]["responses"][200]["content"]["application/json"];
type Handoff = operations["changeTopicMembers"]["requestBody"]["content"]["application/json"]["handoffs"][number];
type Change = { action: "add" } | { action: "remove"; member: Member };

export function TopicMembers({ topic, advisor, members, setMembers, onChanged }: {
  topic: Topic;
  advisor: boolean;
  members: Member[] | undefined;
  setMembers: (members: Member[]) => void;
  onChanged: () => void;
}) {
  const [change, setChange] = useState<Change>();
  const [inactiveMembers, setInactiveMembers] = useState<Member[]>([]);
  const [error, setError] = useState("");
  const toast = useToast();

  useEffect(() => {
    const controller = new AbortController();
    const params = { path: { topicId: topic.id } };
    async function load() {
      try {
        const { data, error } = advisor
          ? await api.GET("/api/topics/{topicId}/members/management", { params, signal: controller.signal })
          : await api.GET("/api/topics/{topicId}/members", { params, signal: controller.signal });
        if (controller.signal.aborted) return;
        if (data) {
          setMembers(Array.isArray(data) ? data : data.members);
          setInactiveMembers(Array.isArray(data) ? [] : data.inactiveMembers);
        }
        setError(data ? "" : errorMessage(error, "无法读取课题成员"));
      } catch {
        if (!controller.signal.aborted) setError("无法读取课题成员");
      }
    }
    void load();
    return () => controller.abort();
  }, [advisor, setMembers, topic.id, topic.version]);

  const canAdd = advisor && members && !["proposed", "revision", "rejected"].includes(topic.state);
  const listMembers = (people: Member[], label: string) => <ul aria-label={label} className="lt-stack">
    {people.map((member) => <li key={member.id} className="lt-row">
      <StudentProfileCard personId={member.id} name={member.name} />
      {advisor && member.id !== topic.ownerId && <Button variant="ghost"
        aria-label={`移出 ${member.name}`} onClick={() => setChange({ action: "remove", member })}>移出</Button>}
    </li>)}
  </ul>;
  return <Card title="成员" actions={canAdd ? [<Button key="add" onClick={() => setChange({ action: "add" })}>新增成员</Button>] : undefined}>
    {error ? <Alert tone="error" title={error} />
      : !members ? <Spinner label="加载课题成员" />
      : <>
        {members.length > 0 ? listMembers(members, "当前成员") : <Empty title="暂无可访问的成员" />}
        {inactiveMembers.length > 0 && <>
          <Text strong>当前不可访问</Text>
          {listMembers(inactiveMembers, "当前不可访问的成员")}
        </>}
      </>}
    {change && <MembershipDialog topic={topic} change={change} members={[...(members ?? []), ...inactiveMembers]}
      close={() => setChange(undefined)}
      onSaved={(next) => {
        setMembers(next);
        if (change.action === "remove") {
          setInactiveMembers((members) => members.filter((member) => member.id !== change.member.id));
        }
        setChange(undefined);
        onChanged();
        toast.success({ title: change.action === "add" ? "已新增成员" : "已移出成员" });
      }} />}
  </Card>;
}

function MembershipDialog({ topic, change, members, close, onSaved }: {
  topic: Topic;
  change: Change;
  members: Member[];
  close: () => void;
  onSaved: (members: Member[]) => void;
}) {
  const adding = change.action === "add";
  const [candidates, setCandidates] = useState<Member[]>([]);
  const [studentId, setStudentId] = useState<string | null>(adding ? null : change.member.id);
  const [scope, setScope] = useState<ScopePreview>();
  const [choices, setChoices] = useState<Record<string, string>>({});
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!adding) return;
    const controller = new AbortController();
    void listStudentCandidates(controller.signal).then(({ data, error }) => {
      if (controller.signal.aborted) return;
      if (data) setCandidates(data);
      else setError(errorMessage(error, "无法读取在组学生"));
    }).catch(() => {
      if (!controller.signal.aborted) setError("无法读取在组学生");
    });
    return () => controller.abort();
  }, [adding]);

  const allHandoffsChosen = scope?.handoffTaskIds.every((id) => Boolean(choices[id])) ?? false;
  async function submit() {
    if (!studentId || saving) return;
    setSaving(true);
    setError("");
    const params = { path: { topicId: topic.id }, header: originHeader() };
    try {
      if (!scope) {
        const result = await api.POST("/api/topics/{topicId}/members/preview", {
          params, body: { action: change.action, studentId },
        });
        if (!result.data) throw new Error(errorMessage(result.error, "无法预览成员变更"));
        setScope(result.data);
        return;
      }
      const handoffs: Handoff[] = scope.handoffTaskIds.map((taskId) => ({
        taskId, assigneeId: choices[taskId] === "detach" ? null : choices[taskId],
      }));
      const result = await api.POST("/api/topics/{topicId}/members", {
        params, body: { action: change.action, studentId, scopeVersion: scope.scopeVersion, handoffs },
      });
      if (result.response.status === 409) {
        setScope(undefined);
        setChoices({});
        throw new Error("范围已更新，请重新预览");
      }
      if (!result.data) throw new Error(errorMessage(result.error, "无法更新成员"));
      onSaved(result.data);
    } catch (failure) {
      setError(errorMessage(failure, "无法更新成员"));
    } finally {
      setSaving(false);
    }
  }

  const eligible = candidates.filter((candidate) => candidate.id !== topic.ownerId
    && !members.some((member) => member.id === candidate.id));
  const labels = (people: Member[]) => people.map(({ id, name }) => ({
    value: id,
    label: people.some((other) => other.id !== id && other.name === name) ? `${name}（${id.slice(0, 6)}）` : name,
  }));
  return <Dialog open title={adding ? "新增成员" : "移出成员"}
    onOpenChange={(open) => { if (!open && !saving) close(); }}
    footer={<div className="lt-row">
      <Button disabled={saving} variant="ghost" onClick={close}>取消</Button>
      <Button tone="accent" loading={saving} disabled={!studentId || Boolean(scope && !allHandoffsChosen)}
        onClick={() => void submit()}>{scope ? adding ? "确认加入" : "确认移出" : "预览"}</Button>
    </div>}>
    <div className="lt-stack">
      {error && <Alert tone="error" title={error} />}
      {adding ? <Form.Item label="学生" required>
        <Select label="学生" searchable placeholder="选择在组学生" value={studentId} disabled={saving || Boolean(scope)}
          options={labels(eligible)} onValueChange={setStudentId} />
      </Form.Item> : <StudentProfileCard personId={change.member.id} name={change.member.name} />}
      {scope && <>
        <Text>{adding ? "新增成员可读取加入前和加入后的全部课题任务材料。" : "移出后按当前成员关系核对任务及材料访问权限。"}</Text>
        <InlineList aria-label="变更后成员">
          {scope.members.map((member) => <StudentProfileCard key={member.id} personId={member.id} name={member.name} />)}
        </InlineList>
        {scope.inactiveMembers.length > 0 && <>
          <Text strong>资格恢复后可访问</Text>
          <InlineList aria-label="资格恢复后可访问的成员">
            {scope.inactiveMembers.map((member) => <StudentProfileCard key={member.id} personId={member.id} name={member.name} />)}
          </InlineList>
        </>}
        <Text>{scope.tasks.length} 项任务 · {scope.logCount} 条日志 · {scope.logVersionCount} 份日志版本 · {scope.attachmentCount} 份附件 · {scope.discussionCount} 条讨论</Text>
        {scope.tasks.length > 0 && <ul aria-label="涉及任务" className="lt-stack">
          {scope.tasks.map((task) => <li key={task.id}>
            <Text>{task.title} · v{task.version}</Text>
            {scope.handoffTaskIds.includes(task.id) && <Form.Item label="任务交接" required>
              <Select label={`任务交接 · ${task.title}`} value={choices[task.id] ?? null} placeholder="选择接手成员或解除归属"
                options={[...labels(scope.members), { value: "detach", label: "解除课题归属" }]} disabled={saving}
                onValueChange={(value) => setChoices({ ...choices, [task.id]: value ?? "" })} />
            </Form.Item>}
          </li>)}
        </ul>}
      </>}
    </div>
  </Dialog>;
}
