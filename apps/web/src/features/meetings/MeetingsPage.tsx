import * as React from "react";
import {
  Alert,
  Button,
  Calendar,
  DataList,
  DatePicker,
  Dialog,
  Empty,
  Form,
  InlineList,
  Input,
  Link,
  PageLayout,
  Select,
  Tag,
  Text,
  Toolbar,
  useToast,
} from "@bixlab/mtone";
import {
  api,
  errorMessage,
  KIND_LABELS,
  originHeader,
  type PersonView,
} from "../../lib/api";
import { useSession } from "../auth/session";
import { navigate } from "../../lib/navigation";
import { listPeople } from "../people/queries";
import { listMeetings, type MeetingSummary } from "./queries";

function todayDate(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export function MeetingsPage() {
  const { session } = useSession();
  const toast = useToast();
  const canManage = Boolean(
    session?.access === "full" &&
      (session.effective.kind === "advisor" || session.effective.roles.includes("admin")),
  );

  const [meetings, setMeetings] = React.useState<MeetingSummary[] | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [search, setSearch] = React.useState("");
  const [selectedDate, setSelectedDate] = React.useState<string>();
  const [page, setPage] = React.useState(1);
  const toolbarRef = React.useRef<HTMLDivElement>(null);

  const [createOpen, setCreateOpen] = React.useState(false);
  const [members, setMembers] = React.useState<PersonView[]>([]);
  const [heldDate, setHeldDate] = React.useState(todayDate);
  const [title, setTitle] = React.useState("");
  const [attendeeIds, setAttendeeIds] = React.useState<string[]>([]);
  const [creating, setCreating] = React.useState(false);
  const [createError, setCreateError] = React.useState<string | null>(null);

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

  const meetingCounts = React.useMemo(() => {
    const counts = new Map<string, number>();
    for (const { heldDate } of meetings ?? []) {
      counts.set(heldDate, (counts.get(heldDate) ?? 0) + 1);
    }
    return counts;
  }, [meetings]);

  const filterByDate = (date?: string) => {
    setSelectedDate(date);
    setPage(1);
  };

  const openCreateDialog = async () => {
    setCreateError(null);
    setHeldDate(todayDate());
    setTitle("");
    setAttendeeIds(session?.effective.personId ? [session.effective.personId] : []);
    setCreateOpen(true);
    const res = await listPeople();
    if (res.data) {
      setMembers(res.data.filter((p) => p.inGroup && p.kind !== "external"));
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
          title: title.trim(),
          attendeeIds,
        },
      });
      if (res.data) {
        setCreateOpen(false);
        toast.success({ title: "组会已安排" });
        navigate(`/meetings/${res.data.id}`);
      } else {
        setCreateError(errorMessage(res.error, "创建组会失败"));
      }
    } finally {
      setCreating(false);
    }
  };

  return (
    <PageLayout title="组会" bordered={false}>
      <div className="lt-meetings-layout">
        <DataList
          className="lt-meeting-list"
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
            onChange: setSearch,
            match: (meeting, query) => meeting.title.toLocaleLowerCase().includes(query.toLocaleLowerCase()),
          }}
          filter={selectedDate ? (meeting) => meeting.heldDate === selectedDate : undefined}
          pagination={meetings ? { page, pageSize: 10, onPageChange: setPage } : undefined}
          toolbar={
            <Toolbar
              ref={toolbarRef}
              aria-label="组会列表操作"
              controlStyle="default"
              search={<DataList.Search label="搜索组会主题" placeholder="搜索组会主题" />}
              start={selectedDate && (
                <Tag
                  closable
                  closeLabel="清除日期筛选"
                  onClose={() => {
                    filterByDate();
                    toolbarRef.current?.querySelector("input")?.focus();
                  }}
                >
                  {selectedDate}
                </Tag>
              )}
              end={canManage && (
                <Button variant="solid" tone="accent" onClick={() => void openCreateDialog()}>
                  安排组会
                </Button>
              )}
            />
          }
          renderItem={(meeting) => (
            <DataList.Item
              title={<Link href={`/meetings/${meeting.id}`}><Text strong>{meeting.title}</Text></Link>}
              description={
                <InlineList>
                  <time dateTime={meeting.heldDate}>{meeting.heldDate}</time>
                  <span>参会 {meeting.attendeeCount} 人</span>
                  <span>汇报 {meeting.presentationCount} 份</span>
                </InlineList>
              }
            />
          )}
        />
        <Calendar
          className="lt-meeting-calendar"
          fullscreen={false}
          role="region"
          aria-label="组会日历"
          onSelect={(date, { source }) => {
            if (source === "date") filterByDate(date);
          }}
          cellRender={(date, { type }) => {
            if (type !== "date") return null;
            const count = meetingCounts.get(date);
            return (
              <span data-meeting-date-filter={date === selectedDate || undefined}>
                {count && <Text strong>{count} 场</Text>}
              </span>
            );
          }}
        />
      </div>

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
