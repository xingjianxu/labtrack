import { useEffect, useRef, useState } from "react";
import { Alert, Form, Select, Text } from "@bixlab/mtone";
import type { components } from "@labtrack/api-client";
import { api, errorMessage, originHeader } from "../../lib/api";
import { useSession } from "../auth/session";
import { listStudentCandidates } from "../people/queries";
import { StudentProfileCard } from "../people/StudentDirectory";
import type { Topic } from "../topics/queries";
import { TaskDialog } from "./TaskDialog";
import {
  canManageTasks, emptyTask, TaskFields, TaskTopicField, useAssignableTaskTopics, useTaskTopics, type TaskDetail,
} from "./TaskFields";

type Candidate = components["schemas"]["PersonRef"];

export function CreateTaskDialog({ assigneeId, topicContext, reportContext, preferMainTopic = false, onSaved, onClose }: {
  assigneeId?: string;
  topicContext?: { topic: Topic; members: Candidate[] };
  reportContext?: {
    studentId: string; studentName: string; weekStart: string; version: number; topics: Array<Pick<Topic, "id" | "title">>;
  };
  preferMainTopic?: boolean;
  onSaved: (detail: TaskDetail) => void;
  onClose: () => void;
}) {
  const { session } = useSession();
  const manager = canManageTasks(session?.effective);
  const advisor = session?.access === "full" && session.effective.inGroup && session.effective.kind === "advisor";
  const student = session?.access === "full" && session.effective.inGroup && session.effective.kind === "student";
  const reportCommand = useRef<{ payload: string; requestId: string }>(undefined);
  const [draft, setDraft] = useState(emptyTask);
  const [candidates, setCandidates] = useState<Candidate[]>([]);
  const [selectedAssignee, setSelectedAssignee] = useState<string | null>(assigneeId ?? null);
  const [candidateError, setCandidateError] = useState("");
  const [topicChoice, setTopicChoice] = useState<string | null | undefined>(topicContext?.topic.id);
  const studentId = reportContext?.studentId ?? (manager ? selectedAssignee : session?.effective.personId) ?? undefined;
  const canChooseTopic = Boolean(studentId) && (advisor || student);
  const loadTopics = canChooseTopic && !topicContext && !reportContext;
  const advisorTopics = useAssignableTaskTopics(loadTopics && advisor ? studentId : undefined);
  const studentTopics = useTaskTopics(loadTopics && student, manager ? studentId : undefined);
  const topicResult = advisor ? advisorTopics : studentTopics;
  const selectableTopics = advisor ? advisorTopics?.topics : studentTopics?.topics?.filter((topic) => topic.state === "active");
  const topics = reportContext?.topics ?? (topicContext ? [topicContext.topic] : selectableTopics ?? []);
  const assignable = topicContext?.members ?? candidates;
  const defaultMainTopic = loadTopics && advisor && preferMainTopic && studentId === assigneeId;
  const defaultTopic = defaultMainTopic
    ? advisorTopics?.topics && (advisorTopics.topics.find((topic) => topic.role === "main")?.id ?? null)
    : null;
  const selectedTopic = topicChoice === undefined ? defaultTopic : topicChoice;

  useEffect(() => {
    if (!manager || topicContext || reportContext) return;
    const controller = new AbortController();
    async function loadCandidates() {
      try {
        const result = await listStudentCandidates(controller.signal);
        if (controller.signal.aborted) return;
        if (result.data) setCandidates(result.data);
        else setCandidateError(errorMessage(result.error, "无法读取执行人候选"));
      } catch {
        if (!controller.signal.aborted) setCandidateError("无法读取执行人候选");
      }
    }
    void loadCandidates();
    return () => controller.abort();
  }, [manager, topicContext, reportContext]);

  async function save() {
    if (!draft.title.trim()) throw new Error("请填写任务标题");
    if (manager && !studentId) throw new Error("请选择执行人");
    if (selectedTopic === undefined) throw new Error(topicResult?.error ?? "正在加载课题，请稍候");
    const body = { ...draft, topicId: selectedTopic };
    if (reportContext) {
      const payload = JSON.stringify([reportContext.studentId, reportContext.weekStart, reportContext.version, body]);
      if (reportCommand.current?.payload !== payload) {
        reportCommand.current = { payload, requestId: crypto.randomUUID() };
      }
    }
    const result = reportContext
      ? await api.POST("/api/reports/{studentId}/{weekStart}/tasks", {
        params: { path: { studentId: reportContext.studentId, weekStart: reportContext.weekStart }, header: originHeader() },
        body: { ...body, version: reportContext.version, requestId: reportCommand.current?.requestId },
      })
      : await api.POST("/api/tasks", {
        params: { header: originHeader() },
        body: { ...body, ...(manager && selectedAssignee && { assigneeId: selectedAssignee }) },
      });
    if (!result.data) throw new Error(errorMessage(result.error, "无法创建任务"));
    onSaved(result.data);
  }

  return (
    <TaskDialog title={manager ? "交办任务" : "新建任务"} submitLabel="创建任务" close={onClose} save={save}>
      {(saving) => <div className="lt-stack" inert={saving}>
        {candidateError && <Alert tone="error" title={candidateError} />}
        {reportContext ? <Form.Item label="执行人">
          <StudentProfileCard personId={reportContext.studentId} name={reportContext.studentName} />
        </Form.Item> : manager && (
          <Form.Item label="执行人" required>
            <Select
              searchable
              label="执行人"
              placeholder="选择执行人"
              value={selectedAssignee}
              onValueChange={(id) => {
                if (id === selectedAssignee) return;
                setSelectedAssignee(id);
                if (!topicContext) setTopicChoice(null);
              }}
              options={assignable.map((person) => ({
                value: person.id,
                label: assignable.some((other) => other.id !== person.id && other.name === person.name)
                  ? `${person.name}（${person.id.slice(0, 6)}）`
                  : person.name,
              }))}
            />
          </Form.Item>
        )}
        {canChooseTopic && <>
          {topicResult?.error && <Alert tone="error" title={topicResult.error} />}
          <TaskTopicField topics={topics} value={selectedTopic} onChange={setTopicChoice}
            loading={loadTopics && !topicResult} />
          {reportContext && selectedTopic && <Text muted>此任务对该课题当前成员可读。</Text>}
        </>}
        <TaskFields value={draft} onChange={setDraft} showDueDate />
      </div>}
    </TaskDialog>
  );
}
