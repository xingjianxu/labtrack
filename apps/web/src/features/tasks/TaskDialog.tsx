import { useId, useState, type FormEvent, type ReactNode } from "react";
import { Alert, Button, Dialog, Form } from "@bixlab/mtone";
import { errorMessage } from "../../lib/api";

export function TaskDialog({
  title, submitLabel, submitDisabled, close, save, children,
}: {
  title: string;
  submitLabel: string;
  submitDisabled?: boolean;
  close: () => void;
  save: () => Promise<void>;
  children: ReactNode | ((saving: boolean) => ReactNode);
}) {
  const formId = useId();
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (saving || submitDisabled) return;
    setSaving(true);
    setError("");
    try {
      await save();
      close();
    } catch (failure) {
      setError(errorMessage(failure, "操作失败，请稍后重试"));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog open title={title} onOpenChange={(open) => { if (!open && !saving) close(); }} footer={
      <div className="lt-row">
        <Button disabled={saving} variant="ghost" onClick={close}>取消</Button>
        <Button form={formId} type="submit" tone="accent" variant="solid" loading={saving} disabled={submitDisabled}>{submitLabel}</Button>
      </div>
    }>
      <Form id={formId} className="lt-stack" onSubmit={submit} inert={saving} aria-busy={saving}>
        {error && <Alert tone="error" title={error} />}
        {typeof children === "function" ? children(saving) : children}
      </Form>
    </Dialog>
  );
}
