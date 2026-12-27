import { useEffect, useRef, useState } from "react";
import { Alert, Button, Checkbox, Dialog, Empty, Input, Link, Pagination, Spinner, Text } from "@bixlab/mtone";
import { createLink } from "@tanstack/react-router";
import type { operations } from "@labtrack/api-client";
import { api, errorMessage } from "../../lib/api";
import type { JournalDetail, JournalTarget } from "./queries";

const TaskLink = createLink(Link);
const pageSize = 10;
type TaskLabel = JournalDetail["tasks"][number];
type CandidatePage = operations["listJournalTaskCandidates"]["responses"][200]["content"]["application/json"];

type JournalTaskLinksProps = {
  target: JournalTarget;
  revision: number;
  tasks: TaskLabel[];
  writable: boolean;
  busy: boolean;
  save: (taskIds: string[], basedOnRevision: number) => Promise<string | undefined>;
};

export function JournalTaskLinks({ target, revision, tasks, writable, busy, save }: JournalTaskLinksProps) {
  const [open, setOpen] = useState(false);

  if (!writable && !tasks.length && !open) return null;

  return (
    <section aria-label="关联任务" className="journal-sheet-feedback lt-row">
      {tasks.map((task) => (
        <TaskLink key={task.id} to="/tasks/$taskId" params={{ taskId: task.id }}>{task.title}</TaskLink>
      ))}
      {writable && <Button size="sm" variant="outline" disabled={busy} onClick={() => setOpen(true)}>关联任务</Button>}
      {open && <JournalTaskPicker target={target} revision={revision} tasks={tasks} writable={writable}
        busy={busy} save={save} close={() => setOpen(false)} />}
    </section>
  );
}

function JournalTaskPicker({ target, revision, tasks, writable, busy, save, close }: JournalTaskLinksProps & { close: () => void }) {
  const [startingRevision] = useState(revision);
  const [selection, setSelection] = useState(() => tasks.filter(({ executable }) => executable));
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(1);
  const [retry, setRetry] = useState(0);
  const [result, setResult] = useState<CandidatePage>();
  const [error, setError] = useState<string>();
  const [saveError, setSaveError] = useState<string>();
  const [selectionLost, setSelectionLost] = useState(false);
  const currentSelection = useRef(selection);
  currentSelection.current = selection;
  const { studentId, date } = target;

  useEffect(() => {
    if (!writable) return;
    const controller = new AbortController();
    const { signal } = controller;
    setResult(undefined);
    setError(undefined);
    const checkedIds = new Set(currentSelection.current.map(({ id }) => id));
    const selected = [...checkedIds].join(",");
    void api.GET("/api/journals/{studentId}/{date}/task-candidates", {
      params: { path: { studentId, date }, query: { q: query, offset: (page - 1) * pageSize, limit: pageSize, selected } },
      signal,
    }).then(({ data, error }) => {
      if (signal.aborted) return;
      if (!data) {
        setError(errorMessage(error, "无法读取可关联任务"));
        return;
      }
      if (checkedIds.size !== data.selected.length) {
        const permitted = new Set(data.selected.map(({ id }) => id));
        setSelection((previous) => previous.filter(({ id }) => !checkedIds.has(id) || permitted.has(id)));
        setSelectionLost(true);
      }
      const lastPage = Math.max(1, Math.ceil(data.total / pageSize));
      if (lastPage < page) setPage(lastPage);
      else setResult(data);
    }).catch(() => { if (!signal.aborted) setError("无法读取可关联任务"); });
    return () => controller.abort();
  }, [studentId, date, writable, query, page, retry]);

  useEffect(() => {
    const recheck = () => setRetry((value) => value + 1);
    window.addEventListener("focus", recheck);
    return () => window.removeEventListener("focus", recheck);
  }, []);

  async function submit() {
    if (!writable || !result || busy || error || selectionLost) return;
    setSaveError(undefined);
    const failure = await save(selection.map(({ id }) => id), startingRevision);
    if (!failure) {
      close();
      return;
    }
    setSaveError(failure);
    setRetry((value) => value + 1);
  }

  return <Dialog open title="关联任务" onOpenChange={(open) => { if (!open && !busy) close(); }}
    footer={<>
      <Button variant="outline" disabled={busy} onClick={close}>取消</Button>
      <Button tone="accent" disabled={!writable || !result || Boolean(error) || selectionLost} loading={busy}
        onClick={() => void submit()}>保存关联</Button>
    </>}
  >
    <div className="lt-stack">
      {!writable && <Alert tone="warning" title="日志编辑窗口已结束" />}
      {selectionLost && <Alert tone="warning" title="部分所选任务已不由你执行，请关闭后重新打开关联任务。" />}
      {saveError && <Alert tone="error" title={saveError} />}
      {error && <Alert tone="error" title={error} action={<Button size="sm" onClick={() => setRetry((value) => value + 1)}>重试</Button>} />}
      <Input.Search aria-label="搜索可关联任务" placeholder="搜索任务标题" maxLength={200}
        value={query} disabled={busy || !writable} onChange={(event) => {
          setQuery(event.target.value);
          setPage(1);
        }} />
      <div className="lt-row">
        <Text aria-live="polite">已选 {selection.length} 项</Text>
        {selection.map((task) => (
          <Button key={task.id} size="sm" variant="outline" aria-label={`移除 ${task.title}`}
            disabled={busy || !writable} onClick={() => setSelection((previous) => previous.filter(({ id }) => id !== task.id))}>
            {task.title} ×
          </Button>
        ))}
      </div>
      {!result && !error && writable && <Spinner label="加载可关联任务" />}
      {result?.total === 0 && <Empty title={query ? "没有符合条件的任务" : "暂无可关联的任务"} />}
      {result && result.total > 0 && <>
        <ul className="lt-stack">
          {result.items.map((task) => (
            <li key={task.id}><Checkbox checked={selection.some(({ id }) => id === task.id)} disabled={busy || !writable}
              onCheckedChange={(checked) => setSelection((previous) => checked ? [...previous, task]
                : previous.filter(({ id }) => id !== task.id))}>{task.title}</Checkbox></li>
          ))}
        </ul>
        {result.total > pageSize && <Pagination size="sm" total={result.total} pageSize={pageSize} page={page}
          onPageChange={setPage} />}
      </>}
    </div>
  </Dialog>;
}
