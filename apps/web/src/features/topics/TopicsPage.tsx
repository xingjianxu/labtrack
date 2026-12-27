import { useEffect, useState } from "react";
import {
  Alert, Button, DataList, DatePicker, Empty, Form, InlineList, Input,
  PageLayout, Select, Tag, Text, Toolbar, useToast,
} from "@bixlab/mtone";
import { PageLink as Link } from "../../lib/page-link";
import { errorMessage } from "../../lib/api";
import { navigate, useRoute } from "../../lib/navigation";
import { useSession } from "../auth/session";
import { listContributorCandidates } from "../people/queries";
import { StudentProfileCard } from "../people/StudentDirectory";
import { TaskDialog } from "../tasks/TaskDialog";
import { createTopic, listTopics, type Topic, type TopicDraft } from "./queries";

const stateLabels: Record<Topic["state"], string> = {
  proposed: "待确认",
  revision: "待补充",
  active: "进行中",
  paused: "已暂停",
  completed: "已完成",
  terminated: "已终止",
  rejected: "未采纳",
};

export function TopicState({ state }: { state: Topic["state"] }) {
  const tone = state === "active" || state === "completed" ? "success"
    : state === "proposed" || state === "revision" ? "info" : "neutral";
  return <Tag tone={tone}>{stateLabels[state]}</Tag>;
}

export function TopicsPage() {
  const { session } = useSession();
  const advisor = session?.effective.kind === "advisor";
  const toast = useToast();
  const [topics, setTopics] = useState<Topic[]>();
  const [error, setError] = useState("");
  const [creating, setCreating] = useState(false);
  const [retry, setRetry] = useState(0);
  const { pathname, search: query } = useRoute();
  const params = new URLSearchParams(query);
  const search = params.get("q") ?? "";
  const pageNumber = Number(params.get("page"));
  const page = Number.isSafeInteger(pageNumber) && pageNumber > 0 ? pageNumber : 1;

  function updateSearch(value: string, nextPage: number) {
    const params = new URLSearchParams();
    if (value) params.set("q", value);
    if (nextPage > 1) params.set("page", String(nextPage));
    const suffix = params.toString();
    navigate(suffix ? pathname + "?" + suffix : pathname, { replace: true });
  }

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    void listTopics(undefined, signal).then(({ data, error }) => {
      if (signal.aborted) return;
      if (data) {
        setTopics(data);
        setError("");
      }
      else setError(errorMessage(error, "无法读取研究课题"));
    }).catch(() => {
      if (!signal.aborted) setError("无法读取研究课题");
    });
    return () => controller.abort();
  }, [retry]);

  const label = advisor ? "新建课题" : "提出课题";
  return <PageLayout title="研究课题" bordered={false}>
    <DataList
      items={topics ?? []}
      getKey={(topic) => topic.id}
      getLabel={(topic) => topic.title}
      loading={!topics && !error}
      empty={error ? <Alert title={error} tone="error"
        action={<Button size="sm" onClick={() => setRetry((count) => count + 1)}>重试</Button>} />
        : <Empty title={topics?.length ? "没有符合条件的课题" : "暂无课题"} />}
      search={{ value: search, onChange: (value) => updateSearch(value, 1) }}
      pagination={topics && { page, pageSize: 15, onPageChange: (value) => updateSearch(search, value) }}
      toolbar={<Toolbar
        aria-label="研究课题操作"
        search={<DataList.Search label="搜索课题名称" placeholder="搜索课题名称" />}
        end={<Button tone="accent" variant="solid" onClick={() => setCreating(true)}>{label}</Button>}
      />}
      renderItem={(topic) => <DataList.Item
        title={<Link href={`/topics/${topic.id}`}><Text strong>{topic.title}</Text></Link>}
        description={
          <InlineList>
            {(advisor || topic.ownerId !== session?.effective.personId) && <StudentProfileCard personId={topic.ownerId} name={topic.ownerName} />}
            {topic.mainFor && <span>主课题</span>}
            {topic.dueDate && <time dateTime={topic.dueDate}>{topic.dueDate}</time>}
          </InlineList>
        }
        trailing={<TopicState state={topic.state} />}
      />}
    />
    {creating && <TopicEditor
      title={label}
      submitLabel={advisor ? "创建课题" : "提交提议"}
      chooseOwner={advisor}
      close={() => setCreating(false)}
      save={async (body) => {
        const response = await createTopic(body);
        if (!response.data) throw new Error(errorMessage(response.error));
        toast.success({ title: advisor ? "课题已创建" : "提议已提交" });
        navigate(`/topics/${response.data.id}`);
      }}
    />}
  </PageLayout>;
}

export function TopicEditor({ topic, title, submitLabel, chooseOwner = false, close, save }: {
  topic?: Topic;
  title: string;
  submitLabel: string;
  chooseOwner?: boolean;
  close: () => void;
  save: (draft: TopicDraft) => Promise<void>;
}) {
  const [draft, setDraft] = useState<TopicDraft>(() => ({
    title: topic?.title ?? "",
    goal: topic?.goal ?? null,
    expected: topic?.expected ?? null,
    dueDate: topic?.dueDate ?? null,
  }));
  const [students, setStudents] = useState<{ value: string; label: string }[]>();
  const [studentError, setStudentError] = useState("");

  useEffect(() => {
    if (!chooseOwner) return;
    const controller = new AbortController();
    const { signal } = controller;
    void listContributorCandidates(signal, { scope: "advisors_and_students" }).then(({ data, error }) => {
      if (signal.aborted) return;
      if (!data) {
        setStudentError(errorMessage(error, "无法读取在组学生"));
        return;
      }
      const candidates = data.filter((person) => person.kind === "student" && person.inGroup);
      const counts = new Map<string, number>();
      for (const person of candidates) counts.set(person.name, (counts.get(person.name) ?? 0) + 1);
      setStudents(candidates.map(({ id, name }) => ({
        value: id,
        label: counts.get(name) === 1 ? name : `${name}（${id.slice(0, 6)}）`,
      })));
    }).catch(() => {
      if (!signal.aborted) setStudentError("无法读取在组学生");
    });
    return () => controller.abort();
  }, [chooseOwner]);

  return <TaskDialog title={title} submitLabel={submitLabel} close={close} save={async () => {
    if (chooseOwner && !draft.ownerId) throw new Error("请选择负责人");
    if (!draft.title.trim()) throw new Error("请填写课题名称");
    await save(draft);
  }}>
    {(saving) => <>
      {chooseOwner && <Form.Item label="负责人" required>
        <Select
          label="负责人" placeholder="选择在组学生" searchable value={draft.ownerId ?? null}
          disabled={saving || !students} options={students ?? []}
          onValueChange={(ownerId) => setDraft({ ...draft, ownerId: ownerId ?? undefined })}
        />
      </Form.Item>}
      {studentError && <Alert title={studentError} tone="error" />}
      {!topic?.mainFor && <Form.Item label="课题名称" required>
        <Input aria-label="课题名称" value={draft.title} maxLength={300} required disabled={saving}
          onChange={(event) => setDraft({ ...draft, title: event.target.value })} />
      </Form.Item>}
      <Form.Item label="研究目标">
        <Input.TextArea aria-label="研究目标" maxLength={4000} value={draft.goal ?? ""} disabled={saving}
          onChange={(event) => setDraft({ ...draft, goal: event.target.value || null })} />
      </Form.Item>
      <Form.Item label="预期成果">
        <Input.TextArea aria-label="预期成果" maxLength={4000} value={draft.expected ?? ""} disabled={saving}
          onChange={(event) => setDraft({ ...draft, expected: event.target.value || null })} />
      </Form.Item>
      <Form.Item label="计划完成日期">
        <DatePicker label="计划完成日期" value={draft.dueDate ?? ""} clearable disabled={saving}
          onValueChange={(dueDate) => setDraft({ ...draft, dueDate: dueDate || null })} />
      </Form.Item>
    </>}
  </TaskDialog>;
}
