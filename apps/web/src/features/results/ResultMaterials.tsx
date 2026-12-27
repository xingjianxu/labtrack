import { useState } from "react";
import { Alert, Button, Card, Popconfirm, Table, Upload, useToast } from "@bixlab/mtone";
import { PageLink as Link } from "../../lib/page-link";
import type { components } from "@labtrack/api-client";
import { replaceOwnedFile, unlinkOwnedFile, uploadOwnedFile } from "../../lib/api";

export function ResultMaterials({ domain, ownerId, purposes, files, refresh, editable }: {
  domain: "book" | "project" | "publication";
  ownerId: string;
  purposes: ReadonlyArray<readonly [string, string]>;
  editable: boolean;
  files: components["schemas"]["FileMetadata"][];
  refresh: () => Promise<void>;
}) {
  const toast = useToast();
  const [error, setError] = useState("");

  async function remove(purpose: string, fileId: string) {
    setError("");
    try {
      await unlinkOwnedFile(domain, ownerId, purpose, fileId);
      await refresh();
      toast.success({ title: "归档材料已撤下" });
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "撤下文件失败");
    }
  }

  return (
    <Card title="归档材料">
      {error && <Alert title={error} tone="error" />}
      <div className="lt-table-wrap">
        <Table>
          <thead><tr><th>类型</th><th>当前文件</th>{editable && <th>操作</th>}</tr></thead>
          <tbody>
            {purposes.map(([purpose, label]) => {
              const file = files.find(({ owner }) => owner.purpose === purpose);
              return (
                <tr key={purpose}>
                  <th scope="row">{label}</th>
                  <td>{file ? <Link href={`/api/files/${file.id}`}>{file.filename}</Link> : "未上传"}</td>
                  {editable && <td>
                    <div className="lt-row">
                      <Upload
                        key={file?.id ?? purpose}
                        accept=".pdf,application/pdf"
                        multiple={false}
                        upload={async (selected, { signal }) => {
                          setError("");
                          const result = file
                            ? await replaceOwnedFile(domain, ownerId, purpose, file.id, selected, signal)
                            : await uploadOwnedFile(domain, ownerId, purpose, selected, signal);
                          await refresh();
                          toast.success({ title: "归档材料已保存" });
                          return result;
                        }}
                      >
                        <Button size="sm" variant="outline" aria-label={`${file ? "更换" : "上传"}${label}`}>
                          {file ? "更换" : "上传"}
                        </Button>
                      </Upload>
                      {file && (
                        <Popconfirm
                          title={`确认撤下「${file.filename}」？`}
                          onConfirm={() => remove(purpose, file.id)}
                          trigger={<Button size="sm" variant="ghost" tone="danger" aria-label={`撤下${label}`}>撤下</Button>}
                        />
                      )}
                    </div>
                  </td>}
                </tr>
              );
            })}
          </tbody>
        </Table>
      </div>
    </Card>
  );
}
