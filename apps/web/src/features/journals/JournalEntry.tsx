import {
  BlockEditor,
  type BlockEditorBlock,
  type BlockEditorInput,
} from "@bixlab/mtone-blockeditor";
import "@bixlab/mtone-blockeditor/styles.css";
import "./entry.css";

export function JournalEntry({ blocks, filled, editable, documentKey, onChange }: {
  blocks: readonly BlockEditorInput[];
  filled: boolean;
  editable: boolean;
  documentKey: string;
  onChange?: (blocks: BlockEditorBlock[]) => void;
}) {
  if (!editable && !filled) {
    return <p className="journal-entry-empty">暂无正文</p>;
  }
  return (
    <div className="journal-entry">
      {editable && (
        <div className="journal-entry-hint">
          输入 <kbd>/</kbd> 插入图片、表格或其他内容
        </div>
      )}
      <BlockEditor
        className="journal-entry-editor"
        documentKey={documentKey}
        initialContent={blocks}
        readOnly={!editable}
        borderless
        label="实验日志正文"
        locale="zh"
        onChange={editable ? onChange : undefined}
      />
    </div>
  );
}
