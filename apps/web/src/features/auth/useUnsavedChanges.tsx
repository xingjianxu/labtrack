import { useBlocker } from "@tanstack/react-router";
import { ConfirmDialog } from "@bixlab/mtone";
import { useCallback, useEffect, useRef, useState } from "react";
import { useSession } from "./session";

export function useUnsavedChanges(dirty: boolean, title = "离开编辑？") {
  const { registerExitGuard } = useSession();
  const dirtyRef = useRef(dirty);
  dirtyRef.current = dirty;
  const pending = useRef<(confirmed: boolean) => void>(undefined);
  const exiting = useRef(false);
  const [open, setOpen] = useState(false);

  const finish = useCallback((confirmed: boolean) => {
    const resolve = pending.current;
    pending.current = undefined;
    setOpen(false);
    resolve?.(confirmed);
  }, []);

  const confirmLeave = useCallback(() => {
    if (!dirtyRef.current || exiting.current) return Promise.resolve(true);
    if (pending.current) return Promise.resolve(false);
    return new Promise<boolean>((resolve) => {
      pending.current = resolve;
      setOpen(true);
    });
  }, []);

  const shouldBlockFn = useCallback(async () => !(await confirmLeave()), [confirmLeave]);
  const enableBeforeUnload = useCallback(() => dirtyRef.current && !exiting.current, []);
  useBlocker({ shouldBlockFn, enableBeforeUnload });

  useEffect(() => registerExitGuard(async (exit) => {
    if (!(await confirmLeave()) || exiting.current) return false;
    exiting.current = true;
    try {
      await exit();
      return true;
    } catch (error) {
      exiting.current = false;
      throw error;
    }
  }), [confirmLeave, registerExitGuard]);

  useEffect(() => () => pending.current?.(false), []);

  const dialog = <ConfirmDialog open={open} title={title} description="未保存的修改将丢失。"
    cancelText="继续编辑" confirmText="放弃修改" danger
    onOpenChange={(value) => { if (!value) finish(false); }}
    onConfirm={() => finish(true)} />;
  return { dialog, confirmLeave };
}
