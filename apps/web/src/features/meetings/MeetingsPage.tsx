import * as React from "react";
import {
  Alert,
  Button,
  DataList,
  DatePicker,
  Dialog,
  Empty,
  Form,
  InlineList,
  Input,
  PageLayout,
  Select,
  Text,
  Toolbar,
  useToast,
  type DatePickerRange,
} from "@bixlab/mtone";
import { PageLink as Link } from "../../lib/page-link";
import {
  api,
  errorMessage,
  KIND_LABELS,
  originHeader,
  type PersonView,
} from "../../lib/api";
import { useSession } from "../auth/session";
import { navigate } from "../../lib/navigation";
import { canUseResearchBoard } from "../../lib/route-access";
import { listPeople } from "../people/queries";
import { StudentProfileCard } from "../people/StudentDirectory";
import { formatMeetingDateTime, todayMeetingDate } from "./meeting-time";
import { listMeetings, type MeetingSummary } from "./queries";

export function MeetingsPage({ agendaStudentId }: { agendaStudentId?: string }) {
  const { session } = useSession();
  const toast = useToast();
  const canManage = Boolean(
    session?.access === "full" &&
      (session.effective.kind === "advisor" || session.effective.roles.includes("admin")),
  );

  const [meetings, setMeetings] = React.useState<MeetingSummary[] | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [search, setSearch] = React.useState("");
  const [students, setStudents] = React.useState<PersonView[] | null>(null);
  const [studentError, setStudentError] = React.useState<string | null>(null);
  const [studentId, setStudentId] = React.useState<string | null>(null);
  const [dateRange, setDateRange] = React.useState<DatePickerRange | null>(null);
  const [page, setPage] = React.useState(1);

  const [createOpen, setCreateOpen] = React.useState(false);
  const [members, setMembers] = React.useState<PersonView[]>([]);
  const [heldDate, setHeldDate] = React.useState(todayMeetingDate);
  const [heldTime, setHeldTime] = React.useState("");
  const [title, setTitle] = React.useState("");
  const [attendeeIds, setAttendeeIds] = React.useState<string[]>([]);
  const [creating, setCreating] = React.useState(false);
  const [createError, setCreateError] = React.useState<string | null>(null);

  const agendaTargetId = canUseResearchBoard(session) ? agendaStudentId : undefined;
  const agendaStudent = students?.find(({ id, inGroup }) => id === agendaTargetId && inGroup);

  function meetingHref(meetingId: string, presenterIds: string[] = []) {
    return agendaTargetId && !presenterIds.includes(agendaTargetId)
      ? `/meetings/${meetingId}?${new URLSearchParams({ agendaStudentId: agendaTargetId })}`
      : `/meetings/${meetingId}`;
  }

  React.useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    void listMeetings(signal).then((res) => {
      if (signal.aborted) return;
      if (res.data) {
        setMeetings(res.data);
      } else {
        setError(errorMessage(res.error, "无法读取组会列表"));
      }
    }).catch(() => {
      if (!signal.aborted) setError("无法读取组会列表");
    });
    return () => controller.abort();
  }, []);

  React.useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    void listPeople({ query: { kind: "student" }, signal }).then((res) => {
      if (signal.aborted) return;
      if (res.data) {
        setStudents(res.data);
      } else {
        setStudentError(errorMessage(res.error, "无法读取汇报学生"));
      }
    }).catch(() => {
      if (!signal.aborted) setStudentError("无法读取汇报学生");
    });
    return () => controller.abort();
  }, []);

  const studentOptions = React.useMemo(() => {
    const nameCounts = new Map<string, number>();
    for (const { name } of students ?? []) {
      nameCounts.set(name, (nameCounts.get(name) ?? 0) + 1);
    }
    return (students ?? []).map(({ id, name }) => ({
      value: id,
      label: nameCounts.get(name) === 1 ? name : `${name}（${id.slice(0, 6)}）`,
    }));
  }, [students]);

  const openCreateDialog = async () => {
    setCreateError(null);
    setHeldDate(todayMeetingDate());
    setHeldTime("");
    setTitle("");
    setAttendeeIds([...new Set([
      ...(session?.effective.personId ? [session.effective.personId] : []),
      ...(agendaTargetId ? [agendaTargetId] : []),
    ])]);
    setCreateOpen(true);
    const res = await listPeople().catch(() => undefined);
    if (res?.data) {
      setMembers(res.data.filter((p) => p.inGroup && p.kind !== "external"));
    } else {
      setCreateError(errorMessage(res?.error, "无法读取参会成员"));
    }
  };

  const memberOptions = React.useMemo(
    () =>
      members.map((p) => ({
        value: p.id,
        label: `${p.name}（${KIND_LABELS[p.kind]} · ${p.id.slice(0, 6)}）`,
      })),
    [members],
  );

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    setCreateError(null);
    if (!heldDate.trim() || !title.trim()) {
      setCreateError("请填写组会日期与主题");
      return;
    }
    if (attendeeIds.length === 0) {
      setCreateError("至少选择一位参会成员");
      return;
    }
    setCreating(true);
    try {
      const res = await api.POST("/api/meetings", {
        params: { header: originHeader() },
        body: {
          heldDate: heldDate.trim(),
          heldTime: heldTime || null,
          title: title.trim(),
          attendeeIds,
        },
      });
      if (res.data) {
        setCreateOpen(false);
        toast.success({ title: "组会已安排" });
        navigate(meetingHref(res.data.id));
      } else {
        setCreateError(errorMessage(res.error, "创建组会失败"));
      }
    } catch {
      setCreateError("创建组会失败");
    } finally {
      setCreating(false);
    }
  };

  return (
    <PageLayout title={agendaTargetId ? "选择组会" : "组会"} bordered={false}
      actions={agendaStudent && <StudentProfileCard personId={agendaStudent.id} name={agendaStudent.name} />}>
      <DataList
        aria-label="组会列表"
        items={meetings ?? []}
        getKey={(meeting) => meeting.id}
        getLabel={(meeting) => meeting.title}
        loading={meetings === null && !error}
        empty={error ? <Alert tone="error" title={error} /> : (
          <Empty title={meetings?.length ? "没有符合条件的组会" : "暂无组会排期"} />
        )}
        search={{
          value: search,
          onChange: (value) => {
            setSearch(value);
            setPage(1);
          },
          match: (meeting, query) => meeting.title.toLocaleLowerCase().includes(query.toLocaleLowerCase()),
        }}
        filter={(meeting) =>
          (!studentId || meeting.presenterIds.includes(studentId)) &&
          (!dateRange || (meeting.heldDate >= dateRange[0] && meeting.heldDate <= dateRange[1]))
        }
        pagination={meetings ? { page, pageSize: 10, onPageChange: setPage } : undefined}
        toolbar={
          <>
            <Toolbar
              aria-label="组会列表操作"
              controlStyle="default"
              search={<DataList.Search label="搜索组会主题" placeholder="搜索组会主题" />}
              start={
                <>
                  <Select
                    className="lt-meeting-student-filter"
                    label="汇报学生"
                    placeholder="汇报学生"
                    options={studentOptions}
                    searchable
                    clearable
                    disabled={students === null}
                    aria-busy={students === null && !studentError}
                    value={studentId}
                    onValueChange={(value) => {
                      setStudentId(value);
                      setPage(1);
                    }}
                  />
                  <DatePicker
                    className="lt-meeting-date-filter"
                    mode="range"
                    label="举行日期范围"
                    clearable
                    value={dateRange}
                    onValueChange={(value) => {
                      setDateRange(value);
                      setPage(1);
                    }}
                  />
                </>
              }
              end={canManage && (
                <Button variant="solid" tone="accent" onClick={() => void openCreateDialog()}>
                  安排组会
                </Button>
              )}
            />
            {studentError && <Alert tone="error" title={studentError} />}
          </>
        }
        renderItem={(meeting) => (
          <DataList.Item
            title={<Link href={meetingHref(meeting.id, meeting.presenterIds)}><Text strong>{meeting.title}</Text></Link>}
            description={
              <InlineList>
                <time dateTime={meeting.heldAt ?? meeting.heldDate}>
                  {formatMeetingDateTime(meeting.heldDate, meeting.heldAt)}
                </time>
                <span>参会 {meeting.attendeeCount} 人</span>
                <span>汇报 {meeting.presentationCount} 份</span>
                {agendaTargetId && meeting.presenterIds.includes(agendaTargetId) && <span>已加入议程</span>}
              </InlineList>
            }
          />
        )}
      />

      <Dialog
        open={createOpen}
        onOpenChange={setCreateOpen}
        title="安排组会"
        footer={
          <div className="lt-row">
            <Button variant="ghost" onClick={() => setCreateOpen(false)}>
              取消
            </Button>
            <Button
              variant="solid"
              tone="accent"
              loading={creating}
              onClick={(e) => {
                void handleCreate(e);
              }}
            >
              创建组会
            </Button>
          </div>
        }
      >
        <Form onSubmit={handleCreate} className="lt-stack">
          {createError && <Alert tone="error" title={createError} />}
          <Form.Item label="举行日期" required>
            <DatePicker value={heldDate} onValueChange={setHeldDate} />
          </Form.Item>
          <Form.Item label="开始时刻（北京时间）">
            <Input type="time" value={heldTime} onChange={(e) => setHeldTime(e.target.value)} />
          </Form.Item>
          <Form.Item label="主题" required>
            <Input
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="例如：第 12 周组会"
            />
          </Form.Item>
          <Form.Item label="参会名册" required>
            <Select
              mode="multiple"
              options={memberOptions}
              value={attendeeIds}
              onValueChange={setAttendeeIds}
              placeholder="选择参会成员"
            />
          </Form.Item>
        </Form>
      </Dialog>
    </PageLayout>
  );
}
