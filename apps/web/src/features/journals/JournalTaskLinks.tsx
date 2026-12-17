import { useEffect, useState } from "react";
import { Alert, Button, Dialog, Link, Select } from "@bixlab/mtone";
import { createLink } from "@tanstack/react-router";
import { useJournalTaskLinks, type JournalTarget } from "./queries";

const TaskLink = createLink(Link);

type JournalTaskLinksProps = {
  target: JournalTarget;
  revision: number;
  reload: number;
  writable: boolean;
  busy: boolean;
  save: (taskIds: string[], basedOnRevision: number) => Promise<string | undefined>;
};

export function JournalTaskLinks({ target, revision, reload, writable, busy, save }: JournalTaskLinksProps) {
  const [retry, setRetry] = useState(0);
  const { data, error, current } = useJournalTaskLinks(target, `${revision}:${reload}:${retry}`);
  const [selection, setSelection] = useState<{ taskIds: string[]; revision: number }>();
  const [saveError, setSaveError] = useState<string>();
  const [saved, setSaved] = useState<{ before: typeof data; taskIds: string[] }>();
  const taskIds = saved && saved.before === data ? saved.taskIds : data?.taskIds ?? [];
  const tasks = data?.tasks ?? [];
  const links = tasks.filter((task) => taskIds.includes(task.id));
  const candidates = tasks.filter((task) => task.assignee.id === target.studentId);
  const selectionUnavailable = selection?.taskIds.some((id) => !candidates.some((task) => task.id === id));
  const canSave = writable && current && !error && !selectionUnavailable;

  useEffect(() => {
    const refresh = () => setRetry((value) => value + 1);
    window.addEventListener("focus", refresh);
    return () => window.removeEventListener("focus", refresh);
  }, []);

  async function submit({ taskIds, revision }: NonNullable<typeof selection>) {
    if (!canSave || busy) return;
    setSaveError(undefined);
    const failure = await save(taskIds, revision);
    if (failure) {
      setSaveError(failure);
    } else {
      setSaved({ before: data, taskIds });
      setSelection(undefined);
    }
    setRetry((value) => value + 1);
  }

  if (error && !selection) {
    return <Alert className="journal-sheet-feedback" tone="error" title={error} action={
      <Button size="sm" onClick={() => setRetry((value) => value + 1)}>重试</Button>
    } />;
  }
  if (!writable && !links.length && !selection) return null;

  return (
    <section aria-label="关联任务" className="journal-sheet-feedback lt-row">
      {!error && links.map((task) => (
        <TaskLink key={task.id} to="/tasks/$taskId" params={{ taskId: task.id }}>{task.title}</TaskLink>
      ))}
      {writable && <Button size="sm" variant="outline" disabled={!current || !data || Boolean(error) || busy}
        onClick={() => {
          setSaveError(undefined);
          setSelection({
            revision,
            taskIds: candidates.filter((task) => taskIds.includes(task.id)).map((task) => task.id),
          });
        }}>关联任务</Button>}
      {selection && (
        <Dialog open title="关联任务" onOpenChange={(open) => { if (!open && !busy) setSelection(undefined); }}
          footer={<>
            <Button variant="outline" disabled={busy} onClick={() => setSelection(undefined)}>取消</Button>
            <Button tone="accent" disabled={!canSave} loading={busy}
              onClick={() => void submit(selection)}>保存关联</Button>
          </>}
        >
          {selectionUnavailable ? (
            <Alert tone="warning" title="部分所选任务已不由你执行，请关闭后重新打开关联任务。" />
          ) : <>
            {(saveError || error) && <Alert tone="error" title={saveError || error} />}
            <Select mode="multiple" label="选择任务" placeholder="选择任务" clearable disabled={!writable || busy}
              options={candidates.map((task) => ({ value: task.id, label: task.title }))}
              value={selection.taskIds} onValueChange={(taskIds) => setSelection({ ...selection, taskIds })} />
          </>}
        </Dialog>
      )}
    </section>
  );
}
