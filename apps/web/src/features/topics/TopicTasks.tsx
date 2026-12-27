import { useEffect, useState } from "react";
import { Alert, Button, Card, DataList, Empty, InlineList, Toolbar } from "@bixlab/mtone";
import { PageLink as Link } from "../../lib/page-link";
import type { components } from "@labtrack/api-client";
import { api, errorMessage } from "../../lib/api";
import { navigate } from "../../lib/navigation";
import { useSession } from "../auth/session";
import { StudentProfileCard } from "../people/StudentDirectory";
import { CreateTaskDialog } from "../tasks/CreateTaskDialog";
import { TaskState, type Task } from "../tasks/TaskFields";
import type { Topic } from "./queries";

export function TopicTasks({ topic, members }: { topic: Topic; members: components["schemas"]["PersonRef"][] }) {
  const { session } = useSession();
  const advisor = session?.effective.kind === "advisor";
  const canCreate = topic.state === "active" && (advisor
    ? members.length > 0
    : members.some((member) => member.id === session?.effective.personId));
  const defaultAssignee = members.find((member) => member.id === topic.ownerId)?.id ?? members[0]?.id;
  const [tasks, setTasks] = useState<Task[]>();
  const [error, setError] = useState("");
  const [page, setPage] = useState(1);
  const [creating, setCreating] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    void api.GET("/api/tasks", { params: { query: { topicId: topic.id } }, signal }).then(({ data, error }) => {
      if (signal.aborted) return;
      setTasks(data);
      setError(data ? "" : errorMessage(error, "无法读取课题任务"));
    }).catch(() => {
      if (!signal.aborted) setError("无法读取课题任务");
    });
    return () => controller.abort();
  }, [topic.id, topic.version, session?.effective.personId]);

  return <Card title="任务">
    <DataList aria-label="课题任务" items={tasks ?? []} getKey={(task) => task.id} getLabel={(task) => task.title}
      loading={!tasks && !error}
      empty={error ? <Alert tone="error" title={error} /> : <Empty title="暂无任务" />}
      pagination={tasks && { page, pageSize: 10, onPageChange: setPage }}
      toolbar={canCreate && <Toolbar end={
        <Button tone="accent" onClick={() => setCreating(true)}>{advisor ? "交办任务" : "新建任务"}</Button>
      } />}
      renderItem={(task) => <DataList.Item
        title={<Link href={`/tasks/${task.id}`}>{task.title}</Link>}
        description={<InlineList>
          <StudentProfileCard personId={task.assignee.id} name={task.assignee.name} />
          {task.dueDate && <time dateTime={task.dueDate}>{task.dueDate}</time>}
        </InlineList>}
        trailing={<TaskState task={task} />}
      />}
    />
    {creating && <CreateTaskDialog assigneeId={defaultAssignee} topicContext={{ topic, members }}
      onClose={() => setCreating(false)} onSaved={({ task }) => navigate(`/tasks/${task.id}`)} />}
  </Card>;
}
