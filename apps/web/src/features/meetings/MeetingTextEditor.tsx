import { useRef } from "react";
import { Alert, Button, Text, useToast } from "@bixlab/mtone";
import { BlockEditor, type BlockEditorInput, type BlockEditorRef } from "@bixlab/mtone-blockeditor";
import "@bixlab/mtone-blockeditor/styles.css";
import type { useMeetingDraft } from "./useMeetingDraft";
import "./meeting-draft.css";

export function MeetingTextEditor({ label, id, version, blocks, attribution, edit, readOnly, busy, unavailable, uploadFile }: {
  label: string;
  id: string;
  version: number;
  blocks: Record<string, unknown>[];
  attribution?: string;
  edit: ReturnType<typeof useMeetingDraft>;
  readOnly: boolean;
  busy?: boolean;
  unavailable?: boolean;
  uploadFile?: (file: File) => Promise<string>;
}) {
  const editor = useRef<BlockEditorRef>(null);
  const toast = useToast();
  const conflict = !readOnly && !busy && edit.conflict;
  const draftOnly = unavailable && edit.draft !== null;

  async function copy() {
    const document = editor.current?.getEditor();
    if (!document) return;
    try {
      await navigator.clipboard.writeText(document.blocksToMarkdownLossy());
      toast.success({ title: "草稿已复制" });
    } catch {
      toast.error({ title: "无法复制草稿，请在编辑器内选取需要复制的内容" });
    }
  }

  return <div className="lt-stack">
    {conflict && <Alert tone="warning" title={`${label}已更新，你的修改仍保留在本页`}
      description="请核对两个版本，再将需要保留的内容合并到草稿。" />}
    <div className={conflict ? "lt-meeting-draft-comparison" : undefined}>
      <div className="lt-stack lt-stack--sm">
        {(conflict || draftOnly) && <div className="lt-row lt-row--between">
          <Text strong>我的草稿</Text>
          <Button size="sm" variant="ghost" onClick={() => void copy()}>复制草稿</Button>
        </div>}
        <BlockEditor ref={editor} documentKey={`${id}-${readOnly ? version : edit.loadedVersion}`}
          initialContent={(edit.draft?.blocks ?? blocks) as BlockEditorInput[]}
          label={label} locale="zh" readOnly={readOnly} onChange={edit.change} uploadFile={uploadFile} />
      </div>
      {conflict && <div className="lt-stack lt-stack--sm">
        <div className="lt-row lt-row--between">
          <Text strong>最新版本</Text>
          {attribution && <Text muted>{attribution}</Text>}
        </div>
        <div className="lt-meeting-draft-latest">
          <BlockEditor documentKey={`${id}-latest-${version}`}
            initialContent={blocks as BlockEditorInput[]} label={`最新${label}`} locale="zh" readOnly />
        </div>
      </div>}
    </div>
    {draftOnly && <Button variant="ghost" onClick={edit.discard}>放弃草稿</Button>}
    {conflict && <div className="lt-row lt-row--between">
      <Button variant="ghost" onClick={edit.discard}>放弃草稿并载入最新版</Button>
      <Button tone="accent" variant="solid" onClick={() => edit.accept(version)}>核对完成，继续编辑</Button>
    </div>}
  </div>;
}
