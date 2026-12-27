import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useBlocker } from "@tanstack/react-router";
import type { BlockEditorBlock } from "@bixlab/mtone-blockeditor";
import { api, errorCode, errorMessage } from "../../lib/api";
import { useSession } from "../auth/session";
import { activeJournalRequest, journalResource, journalWriteParams, type JournalDetail, type JournalTarget } from "./queries";

type Draft = { blocks: BlockEditorBlock[]; revision: number };
type SaveFailure = { message: string; retry: boolean; conflict: boolean };
type WriteResult = { data?: JournalDetail | (Pick<JournalDetail, "revision"> & Partial<Pick<JournalDetail, "tasks">>); error?: unknown; response: Response };
type WriteAction = (detail: JournalDetail) => Promise<WriteResult>;
type WriteOptions = { finishRequestId?: string; basedOnRevision?: number };

const saveDelay = 3000;
const discardPendingMessage = "请先确认放弃未保存内容，或取消后再退出。";

export function useJournalEditing(initial: JournalDetail, onChanged: (detail?: JournalDetail) => void, discardOpen: boolean) {
  const { registerExitGuard } = useSession();
  const [detail, setDetail] = useState(initial);
  const latest = useRef(initial);
  const serverRevision = useRef(initial.revision);
  const draft = useRef<Draft | null>(null);
  const discardPending = useRef(discardOpen);
  const [dirty, setDirty] = useState<Draft | null>(null);
  const [failure, setFailure] = useState<SaveFailure>();
  const [readError, setReadError] = useState("");
  const [editorGeneration, setEditorGeneration] = useState(0);
  const saving = useRef<Promise<boolean> | null>(null);
  const [saveBusy, setSaveBusy] = useState(false);
  const writing = useRef(false);
  const saveAfterAction = useRef(false);
  const [actionBusy, setActionBusy] = useState(false);
  const read = useRef<AbortController | null>(null);
  const path: JournalTarget = { studentId: initial.studentId, date: initial.date };
  const { studentId, date } = path;

  const apply = useCallback((next: JournalDetail) => {
    latest.current = next;
    setDetail(next);
  }, []);

  const updateDraft = useCallback((value: Draft | null) => {
    draft.current = value;
    setDirty(value);
  }, []);

  const refresh = useCallback(async () => {
    read.current?.abort();
    const controller = new AbortController();
    read.current = controller;
    try {
      const result = await api.GET(journalResource, {
        params: { path: { studentId, date } }, signal: controller.signal,
      });
      if (controller.signal.aborted) return false;
      if (!result.data) {
        setReadError(errorMessage(result.error, "无法刷新日志详情"));
        return false;
      }
      if (latest.current.revision !== result.data.revision) {
        serverRevision.current = result.data.revision;
        if (!draft.current) setEditorGeneration((value) => value + 1);
      }
      setReadError("");
      apply(result.data);
      return true;
    } catch {
      if (!controller.signal.aborted) setReadError("无法刷新日志详情");
      return false;
    }
  }, [apply, date, studentId]);

  useEffect(() => () => read.current?.abort(), []);

  const save = useCallback((): Promise<boolean> => {
    if (discardPending.current) return Promise.resolve(false);
    if (saving.current) return saving.current;
    const submitted = draft.current;
    if (!submitted) return Promise.resolve(true);

    read.current?.abort();
    setSaveBusy(true);
    const work = api.PUT(journalResource, {
      params: journalWriteParams({ studentId, date }),
      body: { revision: submitted.revision, blocks: submitted.blocks },
    }).then((result) => {
      if (result.data) {
        if (draft.current === submitted) {
          updateDraft(null);
        } else if (draft.current) {
          updateDraft({ ...draft.current, revision: result.data.revision });
        }
        setFailure(undefined);
        setReadError("");
        apply(result.data);
        onChanged(result.data);
        return true;
      }
      const { status } = result.response;
      const conflict = status === 409;
      const message = errorCode(result.error) === "STALE_VERSION"
        ? "正文已在其他会话更新，当前输入仍保留。查看服务器内容后，可以复制需要保留的修改。"
        : errorMessage(result.error, "无法保存正文，请重试。");
      setFailure({ message, retry: status >= 500 || status === 429, conflict });
      if (conflict) {
        void refresh();
        onChanged();
      }
      return false;
    }).catch(() => {
      setFailure({ message: "无法连接服务，当前输入仍保留。", retry: true, conflict: false });
      return false;
    }).finally(() => {
      saving.current = null;
      setSaveBusy(false);
    });
    saving.current = work;
    return work;
  }, [apply, date, onChanged, refresh, studentId, updateDraft]);

  const flush = useCallback(async (withinAction = false) => {
    while (draft.current) {
      if (writing.current && !withinAction) {
        saveAfterAction.current = true;
        return false;
      }
      if (!(await save())) return false;
    }
    return true;
  }, [save]);

  const shouldBlockNavigation = useCallback(async () => {
    if (discardPending.current || writing.current) return true;
    const saved = await flush();
    return !saved || discardPending.current || writing.current;
  }, [flush]);

  useEffect(() => registerExitGuard(async (exit) => {
    if (discardPending.current) throw new Error(discardPendingMessage);
    if (writing.current) throw new Error("请等待当前日志操作完成后再退出。");
    writing.current = true;
    setActionBusy(true);
    try {
      const saved = await flush(true);
      if (discardPending.current) throw new Error(discardPendingMessage);
      if (!saved) {
        throw new Error("实验日志保存失败。请重试或放弃未保存内容后再退出。");
      }
      await exit();
    } finally {
      writing.current = false;
      saveAfterAction.current = false;
      setActionBusy(false);
    }
  }), [flush, registerExitGuard]);

  useBlocker({
    shouldBlockFn: shouldBlockNavigation,
    enableBeforeUnload: () => Boolean(draft.current) || writing.current,
  });

  useLayoutEffect(() => {
    discardPending.current = discardOpen;
    if (discardOpen || !dirty || saveBusy || actionBusy || (failure && !failure.retry)) return;
    const timer = window.setTimeout(() => {
      if (!writing.current) void save();
    }, saveDelay);
    return () => window.clearTimeout(timer);
  }, [actionBusy, dirty, discardOpen, failure, save, saveBusy]);

  useEffect(() => {
    function keyboard(event: KeyboardEvent) {
      if (event.key.toLowerCase() !== "s" || !(event.ctrlKey || event.metaKey)) return;
      event.preventDefault();
      if (!discardPending.current) void flush();
    }
    function reload() {
      if (!writing.current && !saving.current) void refresh();
    }
    window.addEventListener("keydown", keyboard);
    window.addEventListener("focus", reload);
    return () => {
      window.removeEventListener("keydown", keyboard);
      window.removeEventListener("focus", reload);
    };
  }, [flush, refresh]);

  useEffect(() => {
    if (!detail.editableUntil || saveBusy || actionBusy) return;
    const until = Date.parse(detail.editableUntil);
    const timer = window.setTimeout(() => {
      if (writing.current || saving.current) return;
      void refresh();
      onChanged();
    }, Math.max(0, until - Date.now() + 300));
    return () => window.clearTimeout(timer);
  }, [actionBusy, detail.editableUntil, onChanged, refresh, saveBusy]);

  function changeBlocks(blocks: BlockEditorBlock[]) {
    if (writing.current) return;
    updateDraft({ blocks, revision: draft.current?.revision ?? detail.revision });
    setFailure((value) => value?.conflict ? value : undefined);
  }

  async function perform(fallback: string, action: WriteAction, { finishRequestId, basedOnRevision }: WriteOptions = {}) {
    if (writing.current) return fallback;
    writing.current = true;
    setActionBusy(true);
    try {
      if (finishRequestId && activeJournalRequest(latest.current)?.id !== finishRequestId) {
        return "修改窗口已变化，请关闭后重新确认。";
      }
      if (finishRequestId && !(await flush(true))) {
        return "正文保存失败，无法提前结束修改。";
      }
      await saving.current;
      if (finishRequestId && activeJournalRequest(latest.current)?.id !== finishRequestId) {
        return "修改窗口已变化，请关闭后重新确认。";
      }
      if (basedOnRevision !== undefined && basedOnRevision < serverRevision.current) {
        return "日志已在其他会话更新，请重新打开关联任务再试。";
      }
      read.current?.abort();
      const current = latest.current;
      const result = await action(current);
      if (result.data) {
        if ("blocks" in result.data) {
          if (!draft.current && result.data.revision !== current.revision) {
            setEditorGeneration((value) => value + 1);
          }
          apply(result.data);
        } else {
          // A local association update leaves the draft's base text intact.
          if (draft.current?.revision === current.revision) {
            updateDraft({ ...draft.current, revision: result.data.revision });
          }
          apply({ ...current, revision: result.data.revision, tasks: result.data.tasks ?? current.tasks });
        }
        setReadError("");
        onChanged(latest.current);
        return;
      }
      if (result.response.status === 409) {
        void refresh();
        onChanged();
      }
      return errorMessage(result.error, fallback);
    } catch {
      return fallback;
    } finally {
      writing.current = false;
      setActionBusy(false);
      if (saveAfterAction.current) {
        saveAfterAction.current = false;
        void flush();
      }
    }
  }

  function discard() {
    if (!draft.current || saving.current || writing.current) return false;
    updateDraft(null);
    setFailure(undefined);
    setEditorGeneration((value) => value + 1);
    void refresh();
    return true;
  }

  return {
    detail, dirty, actionBusy, saveBusy, failure, readError, editorGeneration,
    changeBlocks, save, perform, discard, refresh,
  };
}
