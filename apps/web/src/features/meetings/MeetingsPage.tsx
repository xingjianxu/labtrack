import * as React from "react";
import {
  Alert,
  Button,
  DatePicker,
  Dialog,
  Empty,
  Form,
  Input,
  PageLayout,
  Select,
  Spinner,
  Table,
  Tag,
  Text,
  useToast,
} from "@bixlab/mtone";
import {
  api,
  errorMessage,
  KIND_LABELS,
  originHeader,
  type MeetingSummary,
  type PersonView,
} from "../../api";
import { useSession } from "../../auth";
import { navigate } from "../../router";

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

  const [meetings, setMeetings] = React.useState<MeetingSummary[]>([]);
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState<string | null>(null);

  const [createOpen, setCreateOpen] = React.useState(false);
  const [members, setMembers] = React.useState<PersonView[]>([]);
  const [heldDate, setHeldDate] = React.useState(todayDate);
  const [title, setTitle] = React.useState("");
  const [attendeeIds, setAttendeeIds] = React.useState<string[]>([]);
  const [creating, setCreating] = React.useState(false);
  const [createError, setCreateError] = React.useState<string | null>(null);

  const loadMeetings = React.useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await api.GET("/api/meetings");
      if (res.data) {
        setMeetings(res.data as MeetingSummary[]);
      } else {
        setError(errorMessage(res.error, "无法读取组会列表"));
      }
    } finally {
      setLoading(false);
    }
  }, []);

  React.useEffect(() => {
    void loadMeetings();
  }, [loadMeetings]);

  const openCreateDialog = async () => {
    setCreateError(null);
    setHeldDate(todayDate());
    setTitle("");
    setAttendeeIds(session?.effective.personId ? [session.effective.personId] : []);
    setCreateOpen(true);
    const res = await api.GET("/api/people");
    if (res.data) {
      setMembers((res.data as PersonView[]).filter((p) => p.inGroup && p.kind !== "external"));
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
    <PageLayout
      title="组会"
      bordered={false}
      actions={
        canManage ? (
          <Button
            variant="solid"
            tone="accent"
            onClick={() => {
              void openCreateDialog();
            }}
          >
            安排组会
          </Button>
        ) : undefined
      }
    >
      <div className="lt-stack">
        {error && <Alert tone="error" title={error} />}
        {loading ? (
          <Spinner label="加载组会" />
        ) : meetings.length === 0 ? (
          <Empty title="暂无组会排期" />
        ) : (
          <div className="lt-table-wrap">
            <Table bordered highlightOnHover>
              <thead>
                <tr>
                  <th>举行日期</th>
                  <th>主题</th>
                  <th>参会 / 到场</th>
                  <th>汇报数</th>
                  <th>操作</th>
                </tr>
              </thead>
              <tbody>
                {meetings.map((meeting) => (
                  <tr key={meeting.id}>
                    <td>
                      <Text code>{meeting.heldDate}</Text>
                    </td>
                    <td>
                      <Text strong>{meeting.title}</Text>
                    </td>
                    <td>
                      <Tag tone="neutral">
                        {meeting.attendedCount} / {meeting.attendeeCount} 到场
                      </Tag>
                    </td>
                    <td>{meeting.presentationCount}</td>
                    <td>
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => navigate(`/meetings/${meeting.id}`)}
                      >
                        进入议程
                      </Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </Table>
          </div>
        )}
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
