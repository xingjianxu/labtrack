import * as React from "react";
import {
  Alert,
  Breadcrumb,
  Button,
  Card,
  Dialog,
  Empty,
  Form,
  Input,
  Link,
  PageLayout,
  Paragraph,
  Popconfirm,
  Spinner,
  Table,
  Tag,
  Text,
  Upload,
  useToast,
} from "@bixlab/mtone";
import { BlockEditor, type BlockEditorBlock, type BlockEditorInput } from "@bixlab/mtone-blockeditor";
import "@bixlab/mtone-blockeditor/styles.css";
import {
  api,
  errorCode,
  errorMessage,
  formatBytes,
  originHeader,
  PRESENTATION_KIND_LABELS,
  unlinkOwnedFile,
  uploadOwnedFile,
  type PresentationDetail,
  type PresentationQa,
} from "../../api";
import { navigate } from "../../router";

export function PresentationDetailPage({ presentationId }: { presentationId: string }) {
  const toast = useToast();
  const [detail, setDetail] = React.useState<PresentationDetail | null>(null);
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState<string | null>(null);
  const [actionError, setActionError] = React.useState<string | null>(null);

  const [bodyDraft, setBodyDraft] = React.useState<BlockEditorBlock[] | null>(null);
  const [savingBody, setSavingBody] = React.useState(false);

  // Q&A dialog state
  const [qaOpen, setQaOpen] = React.useState(false);
  const [editingQa, setEditingQa] = React.useState<PresentationQa | null>(null);
  const [qaQuestion, setQaQuestion] = React.useState("");
  const [qaAnswer, setQaAnswer] = React.useState("");
  const [qaSaving, setQaSaving] = React.useState(false);
  const [qaError, setQaError] = React.useState<string | null>(null);

  const load = React.useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await api.GET("/api/presentations/{presentationId}", {
        params: { path: { presentationId } },
      });
      if (res.data) {
        setDetail(res.data as PresentationDetail);
        setBodyDraft(null);
      } else {
        setError(errorMessage(res.error, "无法读取汇报详情"));
      }
    } finally {
      setLoading(false);
    }
  }, [presentationId]);

  React.useEffect(() => {
    void load();
  }, [load]);

  const canEdit = detail?.actions.includes("edit_material") ?? false;

  const handleSaveBody = async () => {
    if (!detail) return;
    setActionError(null);
    setSavingBody(true);
    try {
      const blocks = (bodyDraft ?? detail.bodyBlocks) as Record<string, unknown>[];
      const res = await api.PUT("/api/presentations/{presentationId}/body", {
        params: { header: originHeader(), path: { presentationId: detail.id } },
        body: { version: detail.version, blocks },
      });
      if (res.data) {
        setDetail(res.data as PresentationDetail);
        setBodyDraft(null);
        toast.success({ title: "汇报正文已保存" });
      } else {
        if (errorCode(res.error) === "STALE_VERSION") await load();
        setActionError(errorMessage(res.error, "保存正文失败"));
      }
    } finally {
      setSavingBody(false);
    }
  };

  const handleUnlinkSlide = async (fileId: string) => {
    if (!detail) return;
    setActionError(null);
    try {
      await unlinkOwnedFile("presentation", detail.id, "slides", fileId);
      toast.success({ title: "课件已撤下" });
      await load();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : "撤下课件失败");
    }
  };

  const openNewQa = () => {
    setEditingQa(null);
    setQaQuestion("");
    setQaAnswer("");
    setQaError(null);
    setQaOpen(true);
  };

  const openEditQa = (item: PresentationQa) => {
    setEditingQa(item);
    setQaQuestion(item.question);
    setQaAnswer(item.answer ?? "");
    setQaError(null);
    setQaOpen(true);
  };

  const handleSaveQa = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!detail) return;
    setQaError(null);
    if (!qaQuestion.trim()) {
      setQaError("请填写提问或意见内容");
      return;
    }
    setQaSaving(true);
    try {
      const answerVal = qaAnswer.trim() ? qaAnswer.trim() : null;
      const res = editingQa
        ? await api.PATCH("/api/presentations/{presentationId}/qa/{qaId}", {
            params: { header: originHeader(), path: { presentationId: detail.id, qaId: editingQa.id } },
            body: { question: qaQuestion.trim(), answer: answerVal },
          })
        : await api.POST("/api/presentations/{presentationId}/qa", {
            params: { header: originHeader(), path: { presentationId: detail.id } },
            body: { question: qaQuestion.trim(), answer: answerVal },
          });
      if (res.data) {
        setDetail(res.data as PresentationDetail);
        setQaOpen(false);
        toast.success({ title: editingQa ? "问答已更新" : "问答已添加" });
      } else {
        setQaError(errorMessage(res.error, "保存问答失败"));
      }
    } finally {
      setQaSaving(false);
    }
  };

  const handleDeleteQa = async (qaId: string) => {
    if (!detail) return;
    setActionError(null);
    const res = await api.DELETE("/api/presentations/{presentationId}/qa/{qaId}", {
      params: { header: originHeader(), path: { presentationId: detail.id, qaId } },
    });
    if (res.data) {
      setDetail(res.data as PresentationDetail);
      toast.success({ title: "问答已删除" });
    } else {
      setActionError(errorMessage(res.error, "删除问答失败"));
    }
  };

  if (loading) {
    return (
      <PageLayout title="汇报材料" bordered={false}>
        <Spinner label="加载汇报" />
      </PageLayout>
    );
  }

  if (error || !detail) {
    return (
      <PageLayout title="汇报材料" bordered={false}>
        <div className="lt-stack">
          <Alert tone="error" title={error ?? "汇报不存在"} />
          <Button variant="outline" onClick={() => navigate("/meetings")}>
            返回组会列表
          </Button>
        </div>
      </PageLayout>
    );
  }

  return (
    <PageLayout
      title={`${detail.presenterName} · ${PRESENTATION_KIND_LABELS[detail.kind]}`}
      subtitle={
        <div className="lt-row">
          <Tag tone="info">{detail.meetingHeldDate}</Tag>
          <Tag tone={detail.hasEffectiveMaterial ? "success" : "neutral"}>
            {detail.hasEffectiveMaterial ? "已计入有效材料" : "尚无有效材料"}
          </Tag>
          {detail.materialUpdatedByName && detail.materialUpdatedAt && (
            <Text muted>
              最近更新：{detail.materialUpdatedByName} ·{" "}
              {new Date(detail.materialUpdatedAt).toLocaleString("zh-CN")}
            </Text>
          )}
        </div>
      }
      bordered={false}
      topbar={
        <Breadcrumb
          items={[
            {
              label: "组会",
              href: "/meetings",
              onClick: (e) => {
                e.preventDefault();
                navigate("/meetings");
              },
            },
            {
              label: detail.meetingTitle,
              href: `/meetings/${detail.meetingId}`,
              onClick: (e) => {
                e.preventDefault();
                navigate(`/meetings/${detail.meetingId}`);
              },
            },
            { label: detail.presenterName },
          ]}
        />
      }
    >
      <div className="lt-stack">
        {actionError && <Alert tone="error" title={actionError} />}

        <Card
          title="汇报正文"
          extra={
            canEdit ? (
              <Button
                size="sm"
                variant="solid"
                tone="accent"
                loading={savingBody}
                onClick={() => {
                  void handleSaveBody();
                }}
              >
                保存正文
              </Button>
            ) : undefined
          }
        >
          <BlockEditor
            documentKey={`presentation-body-${detail.id}-${detail.version}`}
            initialContent={detail.bodyBlocks as unknown as BlockEditorInput[]}
            readOnly={!canEdit}
            locale="zh"
            label="汇报正文"
            onChange={setBodyDraft}
            uploadFile={
              canEdit
                ? async (file) => {
                    const meta = await uploadOwnedFile("presentation", detail.id, "media", file);
                    return `/api/files/${meta.id}`;
                  }
                : undefined
            }
          />
        </Card>

        <Card title="汇报课件">
          <div className="lt-stack">
            {canEdit && (
              <Upload
                accept=".pdf,.pptx,.docx,.zip,.png,.jpg,.jpeg,.gif,.webp"
                upload={async (file, ctx) => {
                  ctx.onProgress(20);
                  const meta = await uploadOwnedFile(
                    "presentation",
                    detail.id,
                    "slides",
                    file,
                    ctx.signal,
                  );
                  ctx.onProgress(100);
                  toast.success({ title: `已上传 ${meta.filename}` });
                  await load();
                  return meta;
                }}
              >
                <Button variant="outline">上传课件</Button>
              </Upload>
            )}
            {detail.slides.length === 0 ? (
              <Empty title="尚未上传课件" />
            ) : (
              <div className="lt-table-wrap">
                <Table bordered highlightOnHover>
                  <thead>
                    <tr>
                      <th>文件名</th>
                      <th>大小</th>
                      <th>上传人</th>
                      <th>上传时间</th>
                      <th>操作</th>
                    </tr>
                  </thead>
                  <tbody>
                    {detail.slides.map((slide) => (
                      <tr key={slide.id}>
                        <td>
                          <Link href={`/api/files/${slide.id}`}>{slide.filename}</Link>
                        </td>
                        <td>{formatBytes(slide.byteLength)}</td>
                        <td>{slide.uploaderName}</td>
                        <td>{new Date(slide.uploadedAt).toLocaleString("zh-CN")}</td>
                        <td>
                          <div className="lt-row">
                            <Link href={`/api/files/${slide.id}`}>下载</Link>
                            {canEdit && (
                              <Popconfirm
                                title={`确认撤下课件「${slide.filename}」？`}
                                onConfirm={() => handleUnlinkSlide(slide.id)}
                                trigger={
                                  <Button size="sm" variant="outline" tone="danger">
                                    撤下
                                  </Button>
                                }
                              />
                            )}
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </Table>
              </div>
            )}
          </div>
        </Card>

        <Card
          title="公开问答"
          extra={
            canEdit ? (
              <Button size="sm" variant="solid" tone="accent" onClick={openNewQa}>
                新增问答
              </Button>
            ) : undefined
          }
        >
          {detail.qaItems.length === 0 ? (
            <Empty title="暂无公开问答记录" />
          ) : (
            <div className="lt-stack">
              {detail.qaItems.map((item) => (
                <Card
                  key={item.id}
                  type="inner"
                  title={item.question}
                  extra={
                    canEdit ? (
                      <div className="lt-row">
                        <Button size="sm" variant="outline" onClick={() => openEditQa(item)}>
                          编辑
                        </Button>
                        <Popconfirm
                          title="确认删除此问答？"
                          onConfirm={() => handleDeleteQa(item.id)}
                          trigger={
                            <Button size="sm" variant="outline" tone="danger">
                              删除
                            </Button>
                          }
                        />
                      </div>
                    ) : undefined
                  }
                >
                  <div className="lt-stack lt-stack--sm">
                    <Paragraph style={{ margin: 0 }}>
                      {item.answer ?? <Text muted>待补充回答</Text>}
                    </Paragraph>
                    <Text muted>
                      记录：{item.createdByName} · 更新：{item.updatedByName}（
                      {new Date(item.updatedAt).toLocaleString("zh-CN")}）
                    </Text>
                  </div>
                </Card>
              ))}
            </div>
          )}
        </Card>
      </div>

      <Dialog
        open={qaOpen}
        onOpenChange={setQaOpen}
        title={editingQa ? "编辑问答" : "新增公开问答"}
        footer={
          <div className="lt-row">
            <Button variant="ghost" onClick={() => setQaOpen(false)}>
              取消
            </Button>
            <Button
              variant="solid"
              tone="accent"
              loading={qaSaving}
              onClick={(e) => {
                void handleSaveQa(e);
              }}
            >
              保存
            </Button>
          </div>
        }
      >
        <Form onSubmit={handleSaveQa} className="lt-stack">
          {qaError && <Alert tone="error" title={qaError} />}
          <Form.Item label="提问或意见" required>
            <Input.TextArea
              rows={3}
              value={qaQuestion}
              onChange={(e) => setQaQuestion(e.target.value)}
            />
          </Form.Item>
          <Form.Item label="回答（可后补）">
            <Input.TextArea
              rows={3}
              value={qaAnswer}
              onChange={(e) => setQaAnswer(e.target.value)}
            />
          </Form.Item>
        </Form>
      </Dialog>
    </PageLayout>
  );
}
