import { beijingTime } from "../../lib/business-time";
import * as React from "react";
import {
  Alert,
  Button,
  Card,
  Dialog,
  Empty,
  Form,
  Input,
  PageLayout,
  Paragraph,
  Popconfirm,
  Rate,
  Spinner,
  Table,
  Tag,
  Text,
  Upload,
  useToast,
} from "@bixlab/mtone";
import { PageLink as Link } from "../../lib/page-link";
import {
  api,
  errorCode,
  errorMessage,
  formatBytes,
  originHeader,
  unlinkOwnedFile,
  uploadOwnedFile,
} from "../../lib/api";
import { useDetailBreadcrumb } from "../../layout/breadcrumbs";
import { useSession } from "../auth/session";
import { useUnsavedChanges } from "../auth/useUnsavedChanges";
import { StudentProfileCard } from "../people/StudentDirectory";
import { MeetingActions } from "./MeetingActions";
import { MeetingTextEditor } from "./MeetingTextEditor";
import { useMeetingDraft } from "./useMeetingDraft";
import { WorkRecap, canViewWorkRecap } from "./WorkRecap";
import { PRESENTATION_KIND_LABELS } from "./presentation-kind";
import {
  getPresentation,
  listAdvisorNotes,
  type AdvisorNote,
  type PresentationDetail,
  type PresentationQa,
} from "./queries";

function QaAttribution({ item }: { item: PresentationQa }) {
  const createdParts: React.ReactNode[] = [];
  if (item.createdByName) {
    createdParts.push(
      <StudentProfileCard
        key="created-by"
        personId={item.createdByPersonId}
        name={item.createdByName}
      />,
    );
  }
  if (item.createdAt) {
    createdParts.push(beijingTime(item.createdAt, true));
  }
  const updatedParts: React.ReactNode[] = [];
  if (item.updatedByName) {
    updatedParts.push(
      <StudentProfileCard
        key="updated-by"
        personId={item.updatedByPersonId}
        name={item.updatedByName}
      />,
    );
  }
  if (item.updatedAt) {
    updatedParts.push(beijingTime(item.updatedAt, true));
  }
  const sections: React.ReactNode[] = [];
  if (createdParts.length > 0) {
    sections.push(
      <React.Fragment key="created">
        记录：
        {createdParts.map((part, index) => (
          <React.Fragment key={index}>
            {index > 0 && " · "}
            {part}
          </React.Fragment>
        ))}
      </React.Fragment>,
    );
  }
  if (updatedParts.length > 0) {
    sections.push(
      <React.Fragment key="updated">
        更新：
        {updatedParts.map((part, index) => (
          <React.Fragment key={index}>
            {index > 0 && " · "}
            {part}
          </React.Fragment>
        ))}
      </React.Fragment>,
    );
  }
  if (sections.length === 0) return null;
  return (
    <Text muted>
      {sections.map((section, index) => (
        <React.Fragment key={index}>
          {index > 0 && " · "}
          {section}
        </React.Fragment>
      ))}
    </Text>
  );
}

export function PresentationDetailPage({ presentationId }: { presentationId: string }) {
  const toast = useToast();
  const { session } = useSession();
  const [detail, setDetail] = React.useState<PresentationDetail | null>(null);
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState<string | null>(null);
  const [actionError, setActionError] = React.useState<string | null>(null);

  const body = useMeetingDraft(detail?.version);
  const { discard: discardDraft } = body;
  const { dialog: leaveBody } = useUnsavedChanges(body.draft !== null);
  const [bodyError, setBodyError] = React.useState<string | null>(null);
  const [savingBody, setSavingBody] = React.useState(false);
  const [publishingRecap, setPublishingRecap] = React.useState(false);
  const [decisionRevision, setDecisionRevision] = React.useState(0);

  // Score state
  const [scoreDraft, setScoreDraft] = React.useState<number>(3);
  const [savingScore, setSavingScore] = React.useState(false);

  // Advisor notes state (strictly loaded only for actual in-group advisors)
  const [notes, setNotes] = React.useState<AdvisorNote[]>([]);
  const [myNote, setMyNote] = React.useState("");
  const [notesLoading, setNotesLoading] = React.useState(false);
  const [savingNote, setSavingNote] = React.useState(false);
  const [noteError, setNoteError] = React.useState<string | null>(null);

  // Q&A dialog state
  const [qaOpen, setQaOpen] = React.useState(false);
  const [editingQa, setEditingQa] = React.useState<PresentationQa | null>(null);
  const [qaQuestion, setQaQuestion] = React.useState("");
  const [qaAnswer, setQaAnswer] = React.useState("");
  const [qaSaving, setQaSaving] = React.useState(false);
  const [qaError, setQaError] = React.useState<string | null>(null);

  const loadAdvisorNotes = React.useCallback(async () => {
    setNotesLoading(true);
    setNoteError(null);
    try {
      const res = await listAdvisorNotes(presentationId);
      if (res.data) {
        const list = res.data;
        setNotes(list);
        setMyNote(list.find((n) => n.isOwn)?.content ?? "");
      } else {
        setNoteError(errorMessage(res.error, "无法读取导师备注"));
      }
    } finally {
      setNotesLoading(false);
    }
  }, [presentationId]);

  const receiveDetail = React.useCallback((next: PresentationDetail) => {
    setDetail((current) => {
      if (!current) return next;
      const material = current.version > next.version ? current : next;
      const score = current.score && next.score && current.score.version > next.score.version
        ? current.score : next.score;
      return { ...next, version: material.version, bodyBlocks: material.bodyBlocks,
        slides: material.slides, materialUpdatedByName: material.materialUpdatedByName,
        materialUpdatedByPersonId: material.materialUpdatedByPersonId,
        materialUpdatedAt: material.materialUpdatedAt, hasEffectiveBody: material.hasEffectiveBody,
        hasEffectiveMaterial: material.hasEffectiveMaterial, score };
    });
  }, []);

  const load = React.useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await getPresentation(presentationId);
      if (res.data) {
        const next = res.data;
        receiveDetail(next);
        if (next.score !== undefined) setScoreDraft(next.score.value);
        if (next.actions.includes("view_advisor_notes")) void loadAdvisorNotes();
      } else {
        if ([401, 403].includes(res.response.status)) discardDraft();
        if ([401, 403, 404].includes(res.response.status)) setDetail(null);
        setError(errorMessage(res.error, "无法读取汇报详情"));
      }
    } catch {
      setError("无法读取汇报详情");
    } finally {
      setLoading(false);
    }
  }, [discardDraft, presentationId, loadAdvisorNotes, receiveDetail]);

  React.useEffect(() => {
    void load();
  }, [load]);

  const canEdit = detail?.actions.includes("edit_material") ?? false;
  const canEditScore = detail?.actions.includes("edit_score") ?? false;
  const canViewNotes = detail?.actions.includes("view_advisor_notes") ?? false;

  const handleSaveBody = async () => {
    const submitted = body.latest.current;
    if (!detail || !submitted || body.inFlight.current || body.conflict || publishingRecap) return;
    setBodyError(null);
    body.inFlight.current = true;
    setSavingBody(true);
    try {
      const res = await api.PUT("/api/presentations/{presentationId}/body", {
        params: { header: originHeader(), path: { presentationId: detail.id } },
        body: { version: submitted.version, blocks: submitted.blocks },
      });
      if (res.data) {
        receiveDetail(res.data);
        if (!body.saved(submitted, res.data.version)) toast.success({ title: "汇报正文已保存" });
      } else if ([404, 409].includes(res.response.status)) {
        await load();
      } else {
        setBodyError(errorMessage(res.error, "保存正文失败，请重试"));
      }
    } catch {
      setBodyError("无法连接服务，草稿仍保留。请重试。");
    } finally {
      body.inFlight.current = false;
      setSavingBody(false);
    }
  };

  const handleSaveScore = async () => {
    if (!detail?.score) return;
    setActionError(null);
    setSavingScore(true);
    try {
      const res = await api.PUT("/api/presentations/{presentationId}/score", {
        params: { header: originHeader(), path: { presentationId: detail.id } },
        body: { scoreVersion: detail.score.version, score: scoreDraft },
      });
      if (res.data) {
        const updated = res.data;
        receiveDetail(updated);
        if (updated.score) setScoreDraft(updated.score.value);
        toast.success({ title: "评分已保存" });
      } else {
        if (errorCode(res.error) === "STALE_VERSION") await load();
        setActionError(errorMessage(res.error, "保存评分失败"));
      }
    } finally {
      setSavingScore(false);
    }
  };

  const handleSaveMyNote = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!detail) return;
    setNoteError(null);
    setSavingNote(true);
    try {
      const res = await api.PUT("/api/presentations/{presentationId}/advisor-notes/me", {
        params: { header: originHeader(), path: { presentationId: detail.id } },
        body: { content: myNote },
      });
      if (res.data) {
        const list = res.data;
        setNotes(list);
        setMyNote(list.find((n) => n.isOwn)?.content ?? "");
        toast.success({ title: myNote.trim() ? "内部备注已保存" : "已清空本人备注" });
      } else {
        setNoteError(errorMessage(res.error, "保存备注失败"));
      }
    } finally {
      setSavingNote(false);
    }
  };

  const handleClearMyNote = async () => {
    if (!detail) return;
    setNoteError(null);
    setSavingNote(true);
    try {
      const res = await api.DELETE("/api/presentations/{presentationId}/advisor-notes/me", {
        params: { header: originHeader(), path: { presentationId: detail.id } },
      });
      if (res.data) {
        setNotes(res.data);
        setMyNote("");
        toast.success({ title: "已清空本人备注" });
      } else {
        setNoteError(errorMessage(res.error, "清空备注失败"));
      }
    } finally {
      setSavingNote(false);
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
        receiveDetail(res.data);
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
      receiveDetail(res.data);
      toast.success({ title: "问答已删除" });
    } else {
      setActionError(errorMessage(res.error, "删除问答失败"));
    }
  };

  const loaded = detail;
  useDetailBreadcrumb(loaded?.presenterName, loaded ? {
    label: loaded.meetingTitle,
    href: `/meetings/${loaded.meetingId}`,
  } : undefined);

  if (loading && !detail && !body.draft) {
    return (
      <PageLayout title="汇报材料" bordered={false}>
        <Spinner label="加载汇报" />
      </PageLayout>
    );
  }

  if (!detail) {
    return (
      <PageLayout title="汇报材料" bordered={false}>
        <div className="lt-stack">
          <Alert tone="error" title={error ?? "汇报不存在"} />
          {body.draft && <>
            {leaveBody}
            <MeetingTextEditor label="汇报正文草稿" id={`missing-${presentationId}`}
              version={body.draft.version} blocks={[]} edit={body} readOnly unavailable />
          </>}
        </div>
      </PageLayout>
    );
  }

  return (
    <PageLayout
      title={
        <>
          <StudentProfileCard personId={detail.presenterId} name={detail.presenterName} />
          {` · ${PRESENTATION_KIND_LABELS[detail.kind]}`}
        </>
      }
      subtitle={
        <div className="lt-row">
          <Tag tone="info">{detail.meetingHeldDate}</Tag>
          <Tag tone={detail.hasEffectiveMaterial ? "success" : "neutral"}>
            {detail.hasEffectiveMaterial ? "已计入有效材料" : "尚无有效材料"}
          </Tag>
          {detail.materialUpdatedByName && detail.materialUpdatedAt && (
            <Text muted>
              最近更新：
              <StudentProfileCard
                personId={detail.materialUpdatedByPersonId}
                name={detail.materialUpdatedByName}
              />
              {" · "}
              {beijingTime(detail.materialUpdatedAt, true)}
            </Text>
          )}
        </div>
      }
      bordered={false}
    >
      <div className="lt-stack">
        {error && <Alert tone="error" title={error} />}
        {actionError && <Alert tone="error" title={actionError} />}
        {leaveBody}

        {canViewWorkRecap(session, detail) && <WorkRecap
          key={`work-recap:${session?.real.accountId}:${session?.effective.accountId}:${detail.id}`}
          detail={detail}
          author={session?.effective.kind === "student" && session.effective.accountId === session.real.accountId}
          blocked={body.draft !== null || savingBody}
          onPublishing={setPublishingRecap}
          onPublished={receiveDetail}
          onConflict={load}
          decisionRevision={decisionRevision}
        />}

        {canViewWorkRecap(session, detail) && <MeetingActions
          key={`meeting-actions:${session?.real.accountId}:${session?.effective.accountId}:${detail.id}`}
          detail={detail}
          advisor={session?.effective.kind === "advisor"}
          onSaved={() => setDecisionRevision((revision) => revision + 1)}
        />}

        {detail.score !== undefined && (
          <Card title="组内评分">
            <div className="lt-row lt-row--between">
              <div className="lt-row">
                <Rate
                  count={5}
                  allowClear={false}
                  value={canEditScore ? scoreDraft : detail.score.value}
                  readOnly={!canEditScore}
                  onChange={(v) => {
                    if (v >= 1 && v <= 5) setScoreDraft(v);
                  }}
                />
                <Tag tone="warning">{canEditScore ? scoreDraft : detail.score.value} / 5 分</Tag>
                {detail.score.updatedByName && detail.score.updatedAt ? (
                  <Text muted>
                    最后修改：{detail.score.updatedByName} ·{" "}
                    {beijingTime(detail.score.updatedAt, true)}
                  </Text>
                ) : (
                  <Text muted>默认评分</Text>
                )}
              </div>
              {canEditScore && (
                <Button
                  size="sm"
                  variant="solid"
                  tone="accent"
                  loading={savingScore}
                  disabled={scoreDraft === detail.score.value && detail.score.updatedByName !== null}
                  onClick={() => {
                    void handleSaveScore();
                  }}
                >
                  保存评分
                </Button>
              )}
            </div>
          </Card>
        )}

        <Card
          title="汇报正文"
          extra={canEdit && <div className="lt-row">
            {body.draft && <Tag tone="warning">尚未保存</Tag>}
            {!body.conflict && <Button size="sm" variant="solid" tone="accent" loading={savingBody}
              disabled={publishingRecap || !body.draft} onClick={() => void handleSaveBody()}>
              保存正文
            </Button>}
          </div>}
        >
          {bodyError && <Alert tone="error" title={bodyError} />}
          <MeetingTextEditor label="汇报正文" id={`presentation-body-${detail.id}`}
            version={detail.version} blocks={detail.bodyBlocks}
            attribution={detail.materialUpdatedByName ?? undefined}
            edit={body} readOnly={!canEdit || publishingRecap} busy={savingBody}
            uploadFile={canEdit ? async (file) => {
              const meta = await uploadOwnedFile("presentation", detail.id, "media", file);
              return `/api/files/${meta.id}`;
            } : undefined} />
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
                        <td>
                          <StudentProfileCard
                            personId={slide.uploaderPersonId}
                            name={slide.uploaderName}
                          />
                        </td>
                        <td>{beijingTime(slide.uploadedAt, true)}</td>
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
                    <QaAttribution item={item} />
                  </div>
                </Card>
              ))}
            </div>
          )}
        </Card>

        {canViewNotes && (
          <Card title="导师内部备注" extra={<Tag tone="warning">仅在组导师可见</Tag>}>
            <div className="lt-stack">
              {noteError && <Alert tone="error" title={noteError} />}
              <Form onSubmit={handleSaveMyNote} className="lt-stack lt-stack--sm">
                <Form.Item label="我的备注">
                  <Input.TextArea
                    rows={3}
                    value={myNote}
                    onChange={(e) => setMyNote(e.target.value)}
                    placeholder="仅对在组导师可见，不进入公开记录与审计日志"
                  />
                </Form.Item>
                <div className="lt-row">
                  <Button type="submit" size="sm" variant="solid" tone="accent" loading={savingNote}>
                    保存我的备注
                  </Button>
                  {notes.some((n) => n.isOwn) && (
                    <Popconfirm
                      title="确认清空本人的内部备注？"
                      onConfirm={handleClearMyNote}
                      trigger={
                        <Button size="sm" variant="outline" tone="danger" disabled={savingNote}>
                          清空我的备注
                        </Button>
                      }
                    />
                  )}
                </div>
              </Form>

              {notesLoading ? (
                <Spinner label="加载备注" />
              ) : notes.length === 0 ? (
                <Empty title="暂无导师内部备注" />
              ) : (
                <div className="lt-stack lt-stack--sm">
                  {notes.map((note) => (
                    <Card
                      key={note.authorAccountId}
                      type="inner"
                      title={
                        <div className="lt-row">
                          <Text strong>{note.authorName}</Text>
                          {note.isOwn && <Tag tone="info">本人</Tag>}
                        </div>
                      }
                      extra={
                        <Text muted>{beijingTime(note.updatedAt, true)}</Text>
                      }
                    >
                      <Paragraph style={{ margin: 0, whiteSpace: "pre-wrap" }}>
                        {note.content}
                      </Paragraph>
                    </Card>
                  ))}
                </div>
              )}
            </div>
          </Card>
        )}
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
