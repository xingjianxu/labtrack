import { useState } from "react";
import { Button, Form, Input, Select, Text } from "@bixlab/mtone";
import type { operations } from "@labtrack/api-client";
import { api, errorMessage, originHeader } from "../../lib/api";
import { StudentProfileCard } from "../people/StudentDirectory";
import { TaskDialog } from "./TaskDialog";
import type { Task } from "./TaskFields";

type Decision = operations["decideTaskConfirmations"]["requestBody"]["content"]["application/json"]["items"][number]["decision"];

const decisionLabels: Record<Decision, string> = {
  confirm: "确认",
  confirm_and_accept: "确认并验收",
  decline: "不采纳",
};

export function TaskConfirmation({ task, onSaved, onConflict }: {
  task: Task;
  onSaved: () => void;
  onConflict?: (message: string) => void;
}) {
  const [snapshot, setSnapshot] = useState<Task>();
  if (!task.permissions.confirm) return null;

  return (
    <>
      <Button tone="accent" variant="solid" onClick={() => setSnapshot(task)}>确认任务</Button>
      {snapshot && <TaskConfirmationDialog tasks={[snapshot]} onSaved={onSaved} onConflict={onConflict}
        onClose={() => setSnapshot(undefined)} />}
    </>
  );
}

export function TaskConfirmationDialog({ tasks, onSaved, onClose, onConflict }: {
  tasks: (Pick<Task, "id" | "title" | "assignee" | "version"> & { permissions: Pick<Task["permissions"], "confirmAndAccept"> })[];
  onSaved: () => void;
  onClose: () => void;
  onConflict?: (message: string) => void;
}) {
  const [decision, setDecision] = useState<Decision>("confirm");
  const [note, setNote] = useState("");
  const canAccept = tasks.every((task) => task.permissions.confirmAndAccept);
  const options: Decision[] = canAccept ? ["confirm", "confirm_and_accept", "decline"] : ["confirm", "decline"];

  async function save() {
    const trimmedNote = note.trim();
    if (decision === "decline" && !trimmedNote) throw new Error("请填写不采纳原因");
    const result = await api.POST("/api/tasks/confirmations", {
      params: { header: originHeader() },
      body: { items: tasks.map(({ id, version }) => ({
        taskId: id, version, decision, ...(trimmedNote && { note: trimmedNote }),
      })) },
    });
    if (result.data) {
      onSaved();
      return;
    }
    const message = errorMessage(result.error, "无法处理任务确认");
    if (result.response.status === 409 && onConflict) {
      onConflict(message);
      return;
    }
    throw new Error(message);
  }

  return (
    <TaskDialog title={tasks.length === 1 ? "确认任务" : "批量确认任务"} submitLabel={decisionLabels[decision]}
      close={onClose} save={save}>
      <ul className="lt-stack lt-stack--sm">
        {tasks.map((task) => <li key={task.id} className="lt-row">
          <Text strong>{task.title}</Text>
          <StudentProfileCard personId={task.assignee.id} name={task.assignee.name} />
        </li>)}
      </ul>
      <Form.Item label="处理方式">
        <Select label="处理方式" value={decision} options={options.map((value) => ({ value, label: decisionLabels[value] }))}
          onValueChange={(value) => { if (value) setDecision(value as Decision); }} />
      </Form.Item>
      <Form.Item label={decision === "decline" ? "不采纳原因" : "备注"} required={decision === "decline"}>
        <Input.TextArea aria-label={decision === "decline" ? "不采纳原因" : "备注"} required={decision === "decline"}
          value={note} onChange={(event) => setNote(event.target.value)} />
      </Form.Item>
    </TaskDialog>
  );
}
