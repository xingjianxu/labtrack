import { beijingTime } from "../../lib/business-time";
import * as React from "react";
import {
  Alert,
  Button,
  Card,
  ConfirmDialog,
  DatePicker,
  Dialog,
  Empty,
  Form,
  Input,
  PageLayout,
  Popconfirm,
  Select,
  Spinner,
  Table,
  Tag,
  Text,
  useToast,
} from "@bixlab/mtone";
import {
  api,
  errorCode,
  errorMessage,
  KIND_LABELS,
  originHeader,
  uploadOwnedFile,
  type PersonView,
} from "../../lib/api";
import { navigate } from "../../lib/navigation";
import { canUseResearchBoard } from "../../lib/route-access";
import { useDetailBreadcrumb } from "../../layout/breadcrumbs";
import { useSession } from "../auth/session";
import { useUnsavedChanges } from "../auth/useUnsavedChanges";
import { StudentProfileCard } from "../people/StudentDirectory";
import { listPeople, listStudentCandidates } from "../people/queries";
import { formatMeetingDateTime, formatMeetingTime } from "./meeting-time";
import { PRESENTATION_KIND_LABELS, type PresentationKind } from "./presentation-kind";
import { getMeeting, type MeetingDetail } from "./queries";
import { canViewWorkRecap } from "./WorkRecap";
import { MeetingTextEditor } from "./MeetingTextEditor";
import { useMeetingDraft } from "./useMeetingDraft";

function mergeMeeting(current: MeetingDetail | null, next: MeetingDetail): MeetingDetail {
  if (!current) return next;
  const metadata = current.version > next.version ? current : next;
  const minutes = current.minutesVersion > next.minutesVersion ? current : next;
  return {
    ...metadata,
    minutesVersion: minutes.minutesVersion,
    minutesBlocks: minutes.minutesBlocks,
    minutesUpdatedByName: minutes.minutesUpdatedByName,
    minutesUpdatedAt: minutes.minutesUpdatedAt,
  };
}

const PRESENTATION_KIND_OPTIONS: Array<{ value: PresentationKind; label: string }> = [
  { value: "work", label: PRESENTATION_KIND_LABELS.work },
  { value: "literature", label: PRESENTATION_KIND_LABELS.literature },
];
export function MeetingDetailPage({ meetingId, agendaStudentId }: { meetingId: string; agendaStudentId?: string }) {
  const toast = useToast();
  const { session } = useSession();
  const [meeting, setMeeting] = React.useState<MeetingDetail | null>(null);
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState<string | null>(null);
  const [actionError, setActionError] = React.useState<string | null>(null);

  const [candidates, setCandidates] = React.useState<Array<{ id: string; name: string }> | null>(null);
  const [members, setMembers] = React.useState<PersonView[]>([]);

  const minutes = useMeetingDraft(meeting?.minutesVersion);
  const { discard: discardDraft } = minutes;
  const { dialog: leaveMinutes } = useUnsavedChanges(minutes.draft !== null);
  const [minutesError, setMinutesError] = React.useState<string | null>(null);
  const [savingMinutes, setSavingMinutes] = React.useState(false);

  // Edit meeting metadata dialog
  const [editOpen, setEditOpen] = React.useState(false);
  const [editBase, setEditBase] = React.useState<MeetingDetail>();
  const [editDate, setEditDate] = React.useState("");
  const [editTime, setEditTime] = React.useState("");
  const [editTitle, setEditTitle] = React.useState("");
  const [editing, setEditing] = React.useState(false);
  const [editError, setEditError] = React.useState<string | null>(null);

  // Add presentation dialog
  const [addOpen, setAddOpen] = React.useState(false);
  const [presenterId, setPresenterId] = React.useState<string | null>(null);
  const [presentationKind, setPresentationKind] = React.useState<PresentationKind>("work");
  const [adding, setAdding] = React.useState(false);
  const [addError, setAddError] = React.useState<string | null>(null);
  const didOpenAgenda = React.useRef(false);

  // Edit attendees dialog
  const [rosterOpen, setRosterOpen] = React.useState(false);
  const [rosterIds, setRosterIds] = React.useState<string[]>([]);
  const [savingRoster, setSavingRoster] = React.useState(false);
  const [rosterError, setRosterError] = React.useState<string | null>(null);

  // Delete meeting dialog
  const [deleteOpen, setDeleteOpen] = React.useState(false);

  const loadMeeting = React.useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await getMeeting(meetingId);
      if (res.data) {
        const updated = res.data;
        setMeeting((current) => mergeMeeting(current, updated));
      } else {
        if ([401, 403].includes(res.response.status)) discardDraft();
        if ([401, 403, 404].includes(res.response.status)) setMeeting(null);
        setError(errorMessage(res.error, "无法读取组会详情"));
      }
    } catch {
      setError("无法读取组会详情");
    } finally {
      setLoading(false);
    }
  }, [discardDraft, meetingId]);

  React.useEffect(() => {
    void loadMeeting();
  }, [loadMeeting]);

  const canManage = meeting?.actions.includes("manage_meeting") ?? false;
  const canDeleteMeeting = meeting?.actions.includes("delete_meeting") && !minutes.draft;
  const showScoreColumn = meeting?.presentations.some((p) => p.score !== undefined) ?? false;

  const openEditDialog = () => {
    if (!meeting) return;
    setEditBase(meeting);
    setEditDate(meeting.heldDate);
    setEditTime(formatMeetingTime(meeting.heldAt));
    setEditTitle(meeting.title);
    setEditError(null);
    setEditOpen(true);
  };

  const editConflict = editBase && meeting && editBase.version !== meeting.version;
  const rebaseMeeting = () => {
    if (!meeting || !editBase) return;
    if (editTitle === editBase.title) setEditTitle(meeting.title);
    if (editDate === editBase.heldDate) setEditDate(meeting.heldDate);
    if (editTime === formatMeetingTime(editBase.heldAt)) setEditTime(formatMeetingTime(meeting.heldAt));
    setEditBase(meeting);
    setEditError(null);
  };

  const handleSaveMeeting = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!meeting || !editBase || editConflict || editing) return;
    setEditError(null);
    if (!editDate.trim() || !editTitle.trim()) {
      setEditError("请填写日期和主题");
      return;
    }
    const heldDate = editDate === editBase.heldDate ? undefined : editDate;
    const heldTime = editTime === formatMeetingTime(editBase.heldAt) ? undefined : editTime || null;
    const title = editTitle.trim() === editBase.title ? undefined : editTitle.trim();
    if (heldDate === undefined && heldTime === undefined && title === undefined) {
      setEditOpen(false);
      return;
    }
    setEditing(true);
    try {
      const res = await api.PATCH("/api/meetings/{meetingId}", {
        params: { header: originHeader(), path: { meetingId: meeting.id } },
        body: { version: editBase.version, heldDate, heldTime, title },
      });
      if (res.data) {
        const updated = res.data;
        setMeeting((current) => mergeMeeting(current, updated));
        setEditOpen(false);
        toast.success({ title: "组会信息已更新" });
      } else {
        if (errorCode(res.error) === "STALE_VERSION") await loadMeeting();
        setEditError(errorMessage(res.error, "保存失败"));
      }
    } catch {
      setEditError("无法保存组会信息，请重试");
    } finally {
      setEditing(false);
    }
  };

  const handleSaveMinutes = async () => {
    const submitted = minutes.latest.current;
    if (!meeting || !submitted || minutes.inFlight.current || minutes.conflict) return;
    setMinutesError(null);
    minutes.inFlight.current = true;
    setSavingMinutes(true);
    try {
      const res = await api.PUT("/api/meetings/{meetingId}/minutes", {
        params: { header: originHeader(), path: { meetingId: meeting.id } },
        body: { minutesVersion: submitted.version, blocks: submitted.blocks },
      });
      if (res.data) {
        const updated = res.data;
        setMeeting((current) => mergeMeeting(current, updated));
        if (!minutes.saved(submitted, updated.minutesVersion)) {
          toast.success({ title: "会议纪要已保存" });
        }
      } else if ([404, 409].includes(res.response.status)) {
        await loadMeeting();
      } else {
        setMinutesError(errorMessage(res.error, "保存纪要失败，请重试"));
      }
    } catch {
      setMinutesError("无法连接服务，草稿仍保留。请重试。");
    } finally {
      minutes.inFlight.current = false;
      setSavingMinutes(false);
    }
  };

  const openAddPresentation = React.useCallback((studentId?: string) => {
    setCandidates(null);
    setPresenterId(studentId ?? null);
    setPresentationKind("work");
    setAddError(null);
    setAddOpen(true);
  }, []);

  React.useEffect(() => {
    if (!meeting || !agendaStudentId || !canManage || !canUseResearchBoard(session) || didOpenAgenda.current
      || meeting.presentations.some((item) => item.presenterId === agendaStudentId)) return;
    didOpenAgenda.current = true;
    openAddPresentation(agendaStudentId);
  }, [agendaStudentId, canManage, meeting, openAddPresentation, session]);

  React.useEffect(() => {
    if (!addOpen) return;
    const controller = new AbortController();
    const { signal } = controller;
    void listStudentCandidates(signal).then(({ data, error }) => {
      if (signal.aborted) return;
      if (data) setCandidates(data);
      else setAddError(errorMessage(error, "无法读取汇报学生"));
    }).catch(() => {
      if (!signal.aborted) setAddError("无法读取汇报学生");
    });
    return () => controller.abort();
  }, [addOpen]);

  const handleAddPresentation = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!meeting) return;
    setAddError(null);
    if (!presenterId || !candidates?.some(({ id }) => id === presenterId)) {
      setAddError("请选择汇报学生");
      return;
    }
    setAdding(true);
    try {
      const res = await api.POST("/api/meetings/{meetingId}/presentations", {
        params: { header: originHeader(), path: { meetingId: meeting.id } },
        body: { presenterId, kind: presentationKind },
      });
      if (res.data) {
        const updated = res.data;
        setMeeting((current) => mergeMeeting(current, updated));
        setAddOpen(false);
        toast.success({ title: "已安排汇报并同步加入参会名册" });
      } else {
        setAddError(errorMessage(res.error, "安排汇报失败"));
      }
    } finally {
      setAdding(false);
    }
  };

  const handleMove = async (presentationId: string, direction: "up" | "down") => {
    if (!meeting) return;
    setActionError(null);
    const res = await api.POST("/api/meetings/{meetingId}/presentations/{presentationId}/move", {
      params: { header: originHeader(), path: { meetingId: meeting.id, presentationId } },
      body: { direction },
    });
    if (res.data) {
      const updated = res.data;
      setMeeting((current) => mergeMeeting(current, updated));
    } else {
      setActionError(errorMessage(res.error, "调整顺序失败"));
    }
  };

  const handleDeletePresentation = async (presentationId: string) => {
    if (!meeting) return;
    setActionError(null);
    const res = await api.DELETE("/api/meetings/{meetingId}/presentations/{presentationId}", {
      params: { header: originHeader(), path: { meetingId: meeting.id, presentationId } },
    });
    if (res.data) {
      const updated = res.data;
      setMeeting((current) => mergeMeeting(current, updated));
      toast.success({ title: "已删除空汇报" });
    } else {
      setActionError(errorMessage(res.error, "删除汇报失败"));
    }
  };

  const openRosterDialog = async () => {
    if (!meeting) return;
    setRosterIds(meeting.attendees.map((a) => a.personId));
    setRosterError(null);
    setRosterOpen(true);
    const res = await listPeople();
    if (res.data) {
      setMembers(res.data.filter((p) => p.inGroup && p.kind !== "external"));
    }
  };

  const handleSaveRoster = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!meeting) return;
    setRosterError(null);
    if (rosterIds.length === 0) {
      setRosterError("至少保留一位参会成员");
      return;
    }
    setSavingRoster(true);
    try {
      const res = await api.PUT("/api/meetings/{meetingId}/attendees", {
        params: { header: originHeader(), path: { meetingId: meeting.id } },
        body: { version: meeting.version, attendeeIds: rosterIds },
      });
      if (res.data) {
        const updated = res.data;
        setMeeting((current) => mergeMeeting(current, updated));
        setRosterOpen(false);
        toast.success({ title: "参会名册已更新" });
      } else {
        if (errorCode(res.error) === "STALE_VERSION") await loadMeeting();
        setRosterError(errorMessage(res.error, "更新名册失败"));
      }
    } finally {
      setSavingRoster(false);
    }
  };

  const handleDeleteMeeting = async () => {
    if (!meeting) return;
    setActionError(null);
    const res = await api.DELETE("/api/meetings/{meetingId}", {
      params: {
        header: originHeader(),
        path: { meetingId: meeting.id },
        query: { version: meeting.version },
      },
    });
    if (res.response.status === 204) {
      toast.success({ title: "空组会已删除" });
      navigate("/meetings", { replace: true });
    } else {
      if (errorCode(res.error) === "STALE_VERSION") await loadMeeting();
      setActionError(errorMessage(res.error, "删除组会失败"));
    }
  };

  const candidateOptions = React.useMemo(() => {
    const scheduled = new Set(meeting?.presentations.map((p) => p.presenterId) ?? []);
    return (candidates ?? []).map((c) => ({
      value: c.id,
      label: `${c.name}（${c.id.slice(0, 6)}）`,
      disabled: scheduled.has(c.id),
    }));
  }, [candidates, meeting]);
  const selectedPresenter = candidateOptions.find((candidate) => candidate.value === presenterId && !candidate.disabled);

  const memberOptions = React.useMemo(
    () =>
      members.map((p) => ({
        value: p.id,
        label: `${p.name}（${KIND_LABELS[p.kind]} · ${p.id.slice(0, 6)}）`,
      })),
    [members],
  );

  useDetailBreadcrumb(meeting?.title);

  if (loading && !meeting && !minutes.draft) {
    return (
      <PageLayout title="组会详情" bordered={false}>
        <Spinner label="加载组会" />
      </PageLayout>
    );
  }

  if (!meeting) {
    return (
      <PageLayout title="组会详情" bordered={false}>
        <div className="lt-stack">
          <Alert tone="error" title={error ?? "组会不存在"} />
          {minutes.draft && <>
            {leaveMinutes}
            <MeetingTextEditor label="会议纪要草稿" id={`missing-${meetingId}`}
              version={minutes.draft.version} blocks={[]} edit={minutes} readOnly unavailable />
          </>}
        </div>
      </PageLayout>
    );
  }

  return (
    <PageLayout
      title={meeting.title}
      subtitle={
        <div className="lt-row">
          <Tag tone="info">
            <time dateTime={meeting.heldAt ?? meeting.heldDate}>
              {formatMeetingDateTime(meeting.heldDate, meeting.heldAt)}
            </time>
          </Tag>
          {meeting.location && <Text muted>{meeting.location}</Text>}
        </div>
      }
      bordered={false}
      actions={
        canManage ? (
          <div className="lt-row">
            <Button variant="outline" onClick={openEditDialog}>
              编辑信息
            </Button>
            {canDeleteMeeting && (
              <Button variant="outline" tone="danger" onClick={() => setDeleteOpen(true)}>
                删除组会
              </Button>
            )}
          </div>
        ) : undefined
      }
    >
      <div className="lt-stack">
        {actionError && <Alert tone="error" title={actionError} />}

        <Card
          title="汇报议程"
          extra={
            canManage ? (
              <Button
                size="sm"
                variant="solid"
                tone="accent"
                onClick={() => {
                  void openAddPresentation();
                }}
              >
                安排汇报
              </Button>
            ) : undefined
          }
        >
          {meeting.presentations.length === 0 ? (
            <Empty title="尚未安排学生汇报" />
          ) : (
            <div className="lt-table-wrap">
              <Table bordered highlightOnHover>
                <thead>
                  <tr>
                    <th>顺位</th>
                    <th>汇报人</th>
                    <th>类型</th>
                    <th>材料状态</th>
                    {showScoreColumn && <th>评分</th>}
                    <th>操作</th>
                  </tr>
                </thead>
                <tbody>
                  {meeting.presentations.map((pr, idx) => (
                    <tr key={pr.id}>
                      <td>{pr.position}</td>
                      <td>
                        <StudentProfileCard
                          personId={pr.presenterId}
                          name={pr.presenterName}
                          label={<Text strong>{pr.presenterName}</Text>}
                          fallback={<Text strong>{pr.presenterName}</Text>}
                        />
                      </td>
                      <td>
                        <Tag tone={pr.kind === "work" ? "processing" : "info"}>
                          {PRESENTATION_KIND_LABELS[pr.kind]}
                        </Tag>
                      </td>
                      <td>
                        <div className="lt-row">
                          <Tag tone={pr.hasEffectiveMaterial ? "success" : "neutral"}>
                            {pr.hasEffectiveMaterial ? "有效材料" : "待提交"}
                          </Tag>
                          {pr.slideCount > 0 && <Tag tone="info">课件 {pr.slideCount}</Tag>}
                          {pr.qaCount > 0 && <Tag tone="neutral">问答 {pr.qaCount}</Tag>}
                        </div>
                      </td>
                      {showScoreColumn && (
                        <td>
                          {pr.score !== undefined ? (
                            <div className="lt-row">
                              <Tag tone="warning">{pr.score.value} 分</Tag>
                              {pr.score.updatedByName && (
                                <Text muted>{pr.score.updatedByName}</Text>
                              )}
                            </div>
                          ) : (
                            "—"
                          )}
                        </td>
                      )}
                      <td>
                        <div className="lt-row">
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() => navigate(`/presentations/${pr.id}`)}
                          >
                            {pr.actions.includes("edit_material") ? "维护 / 查看" : "查看材料"}
                          </Button>
                          {canViewWorkRecap(session, pr) && <>
                            <Button size="sm" variant="outline" onClick={() => navigate(`/presentations/${pr.id}#work-recap`)}>
                              会前回顾
                            </Button>
                            {pr.hasEffectiveMaterial && <Button size="sm" variant="outline"
                              onClick={() => navigate(`/presentations/${pr.id}#meeting-decisions`)}>
                              组会决定
                            </Button>}
                          </>}
                          {canManage && (
                            <>
                              <Button
                                size="sm"
                                variant="outline"
                                disabled={idx === 0}
                                onClick={() => {
                                  void handleMove(pr.id, "up");
                                }}
                              >
                                上移
                              </Button>
                              <Button
                                size="sm"
                                variant="outline"
                                disabled={idx === meeting.presentations.length - 1}
                                onClick={() => {
                                  void handleMove(pr.id, "down");
                                }}
                              >
                                下移
                              </Button>
                              {pr.actions.includes("delete_presentation") && (
                                <Popconfirm
                                  title="确认删除这条空汇报？"
                                  onConfirm={() => handleDeletePresentation(pr.id)}
                                  trigger={
                                    <Button size="sm" variant="outline" tone="danger">
                                      删除
                                    </Button>
                                  }
                                />
                              )}
                            </>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </Table>
            </div>
          )}
        </Card>

        {error && <Alert tone="error" title={error} />}
        {leaveMinutes}
        <Card
          title="会议纪要"
          extra={
            <div className="lt-row">
              {minutes.draft && <Tag tone="warning">尚未保存</Tag>}
              {!minutes.conflict && meeting.minutesUpdatedByName && meeting.minutesUpdatedAt && (
                <Text muted>
                  {meeting.minutesUpdatedByName} ·{" "}
                  {beijingTime(meeting.minutesUpdatedAt, true)}
                </Text>
              )}
              {canManage && !minutes.conflict && (
                <Button
                  size="sm"
                  variant="solid"
                  tone="accent"
                  disabled={!minutes.draft}
                  loading={savingMinutes}
                  onClick={() => {
                    void handleSaveMinutes();
                  }}
                >
                  保存纪要
                </Button>
              )}
            </div>
          }
        >
          {minutesError && <Alert tone="error" title={minutesError} />}
          <MeetingTextEditor label="会议纪要" id={`meeting-minutes-${meeting.id}`}
            version={meeting.minutesVersion} blocks={meeting.minutesBlocks}
            attribution={meeting.minutesUpdatedByName && meeting.minutesUpdatedAt
              ? `${meeting.minutesUpdatedByName} · ${beijingTime(meeting.minutesUpdatedAt, true)}`
              : undefined}
            edit={minutes} readOnly={!canManage} busy={savingMinutes}
            uploadFile={canManage ? async (file) => {
              const meta = await uploadOwnedFile("meeting", meeting.id, "media", file);
              return `/api/files/${meta.id}`;
            } : undefined} />
        </Card>

        <Card
          title="参会名册"
          extra={
            canManage ? (
              <Button
                size="sm"
                variant="outline"
                onClick={() => {
                  void openRosterDialog();
                }}
              >
                编辑名册
              </Button>
            ) : undefined
          }
        >
          <div className="lt-table-wrap">
            <Table bordered highlightOnHover>
              <thead>
                <tr>
                  <th>成员</th>
                  <th>类别</th>
                  <th>议程身份</th>
                </tr>
              </thead>
              <tbody>
                {meeting.attendees.map((attendee) => (
                  <tr key={attendee.personId}>
                    <td>
                      <StudentProfileCard
                        personId={attendee.kind === "student" ? attendee.personId : undefined}
                        name={attendee.name}
                        label={<Text strong>{attendee.name}</Text>}
                        fallback={<Text strong>{attendee.name}</Text>}
                      />
                    </td>
                    <td>{KIND_LABELS[attendee.kind]}</td>
                    <td>
                      {attendee.hasPresentation ? <Tag tone="processing">汇报人</Tag> : "—"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </Table>
          </div>
        </Card>
      </div>

      <Dialog
        open={editOpen}
        onOpenChange={(open) => { if (!editing) setEditOpen(open); }}
        title="编辑组会信息"
        footer={
          <div className="lt-row">
            <Button variant="ghost" disabled={editing} onClick={() => setEditOpen(false)}>
              取消
            </Button>
            <Button
              variant="solid"
              tone="accent"
              loading={editing}
              disabled={Boolean(editConflict)}
              onClick={(e) => {
                void handleSaveMeeting(e);
              }}
            >
              保存
            </Button>
          </div>
        }
      >
        <Form onSubmit={handleSaveMeeting} className="lt-stack">
          {editConflict ? <Alert tone="warning" title="组会信息已更新"
            action={<Button size="sm" onClick={rebaseMeeting}>核对后保留我的修改</Button>}>
            最新信息为 {meeting.heldDate} {formatMeetingTime(meeting.heldAt)} · {meeting.title}
          </Alert> : editError && <Alert tone="error" title={editError} />}
          <Form.Item label="举行日期" required>
            <DatePicker value={editDate} disabled={editing} onValueChange={setEditDate} />
          </Form.Item>
          <Form.Item label="开始时刻（北京时间）">
            <Input type="time" value={editTime} disabled={editing} onChange={(e) => setEditTime(e.target.value)} />
          </Form.Item>
          <Form.Item label="主题" required>
            <Input value={editTitle} disabled={editing} onChange={(e) => setEditTitle(e.target.value)} />
          </Form.Item>
        </Form>
      </Dialog>

      <Dialog
        open={addOpen}
        onOpenChange={setAddOpen}
        title="安排学生汇报"
        footer={
          <div className="lt-row">
            <Button variant="ghost" onClick={() => setAddOpen(false)}>
              取消
            </Button>
            <Button
              variant="solid"
              tone="accent"
              loading={adding}
              onClick={(e) => {
                void handleAddPresentation(e);
              }}
            >
              添加至议程
            </Button>
          </div>
        }
      >
        <Form onSubmit={handleAddPresentation} className="lt-stack">
          {addError && <Alert tone="error" title={addError} />}
          {!addError && candidates && presenterId && !selectedPresenter && (
            <Alert tone="warning" title="该生当前无法加入议程" />
          )}
          <Form.Item label="在读学生（已开户）" required>
            <Select
              options={candidateOptions}
              value={selectedPresenter?.value ?? null}
              onValueChange={setPresenterId}
              placeholder="选择汇报人"
            />
          </Form.Item>
          <Form.Item label="汇报类型" required>
            <Select
              options={PRESENTATION_KIND_OPTIONS}
              value={presentationKind}
              onValueChange={(v) => {
                if (v) setPresentationKind(v as PresentationKind);
              }}
            />
          </Form.Item>
        </Form>
      </Dialog>

      <Dialog
        open={rosterOpen}
        onOpenChange={setRosterOpen}
        title="编辑参会名册"
        footer={
          <div className="lt-row">
            <Button variant="ghost" onClick={() => setRosterOpen(false)}>
              取消
            </Button>
            <Button
              variant="solid"
              tone="accent"
              loading={savingRoster}
              onClick={(e) => {
                void handleSaveRoster(e);
              }}
            >
              保存名册
            </Button>
          </div>
        }
      >
        <Form onSubmit={handleSaveRoster} className="lt-stack">
          {rosterError && <Alert tone="error" title={rosterError} />}
          <Form.Item label="参会成员" required>
            <Select
              mode="multiple"
              options={memberOptions}
              value={rosterIds}
              onValueChange={setRosterIds}
            />
          </Form.Item>
        </Form>
      </Dialog>

      <ConfirmDialog
        open={deleteOpen}
        onOpenChange={setDeleteOpen}
        title="确认删除空组会？"
        confirmText="删除"
        cancelText="取消"
        danger
        onConfirm={handleDeleteMeeting}
      />
    </PageLayout>
  );
}
