import { beijingTime } from "../../lib/business-time";
import { useState } from "react";
import { Button, Card, Dialog, Empty, Link, Popconfirm, Table, Upload, useToast } from "@bixlab/mtone";
import type { components } from "@labtrack/api-client";
import { errorMessage, formatBytes, replaceOwnedFile, unlinkOwnedFile, uploadOwnedFile } from "../../lib/api";
import { StudentProfileCard } from "../people/StudentDirectory";

type Attachment = components["schemas"]["TaskAttachment"];
type Purpose = components["schemas"]["TaskAttachmentPurpose"];

const attachmentLabels = {
  student_material: { title: "学生附件", upload: "上传学生附件" },
  advisor_reference: { title: "导师参考文件", upload: "上传参考文件" },
};

export function TaskAttachments({ taskId, purpose, attachments, canUpload, refreshTask }: {
  taskId: string;
  purpose: Purpose;
  attachments: Attachment[];
  canUpload: boolean;
  refreshTask: () => void;
}) {
  const toast = useToast();
  const [uploading, setUploading] = useState<Attachment["file"] | null>();
  const files = attachments.filter((attachment) => attachment.file.owner.purpose === purpose);
  const labels = attachmentLabels[purpose];

  async function upload(file: File, signal: AbortSignal) {
    try {
      if (uploading) await replaceOwnedFile("task", taskId, purpose, uploading.id, file, signal);
      else await uploadOwnedFile("task", taskId, purpose, file, signal);
      toast.success({ title: uploading ? "附件已替换" : "附件已上传" });
      setUploading(undefined);
    } finally {
      refreshTask();
    }
  }

  async function unlink(id: string) {
    try {
      await unlinkOwnedFile("task", taskId, purpose, id);
      toast.success({ title: "附件已撤下" });
    } finally {
      refreshTask();
    }
  }

  return (
    <>
      <Card title={labels.title} extra={canUpload && (
        <Button size="sm" variant="outline" onClick={() => setUploading(null)}>{labels.upload}</Button>
      )}>
        {files.length === 0 ? <Empty title="暂无文件" /> : (
          <div className="lt-table-wrap">
            <Table bordered highlightOnHover>
              <thead>
                <tr>
                  <th>文件</th><th>大小</th><th>上传人</th><th>上传时间</th>
                  {canUpload && <th>操作</th>}
                </tr>
              </thead>
              <tbody>
                {files.map(({ file, uploadedBy, uploadedAt, manage }) => (
                  <tr key={file.id}>
                    <td><Link href={`/api/files/${file.id}`}>{file.filename}</Link></td>
                    <td>{formatBytes(file.byteLength)}</td>
                    <td><StudentProfileCard personId={uploadedBy.id} name={uploadedBy.name} /></td>
                    <td>{beijingTime(uploadedAt, true)}</td>
                    {canUpload && <td>{manage && (
                      <div className="lt-row">
                        <Button size="sm" variant="ghost" onClick={() => setUploading(file)}>替换</Button>
                        <Popconfirm
                          title={`撤下「${file.filename}」？`}
                          okText="确认"
                          cancelText="取消"
                          onConfirm={() => unlink(file.id)}
                          onConfirmError={(failure) => toast.error({ title: errorMessage(failure, "无法撤下附件") })}
                          trigger={<Button size="sm" variant="ghost" tone="danger">撤下</Button>}
                        />
                      </div>
                    )}</td>}
                  </tr>
                ))}
              </tbody>
            </Table>
          </div>
        )}
      </Card>
      {uploading !== undefined && (
        <Dialog
          open
          title={uploading ? `替换「${uploading.filename}」` : labels.upload}
          onOpenChange={(open) => { if (!open) setUploading(undefined); }}
          footer={<Button variant="outline" onClick={() => setUploading(undefined)}>关闭</Button>}
        >
          <Upload multiple={false} disabled={!canUpload} upload={(file, { signal }) => upload(file, signal)} />
        </Dialog>
      )}
    </>
  );
}
