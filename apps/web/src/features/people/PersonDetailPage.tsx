import { beijingTime } from "../../lib/business-time";
import * as React from "react";
import {
  Alert,
  Button,
  Card,
  ConfirmDialog,
  PageLayout,
  PropertyItem,
  PropertyList,
  Spinner,
  Tag,
  Text,
  useToast,
} from "@bixlab/mtone";
import { PageLink as Link } from "../../lib/page-link";
import {
  api,
  DEGREE_LABELS,
  errorMessage,
  KIND_LABELS,
  originHeader,
  type PersonView,
} from "../../lib/api";
import { useSession } from "../auth/session";
import { navigate } from "../../lib/navigation";
import { canUseMyResearch, canUseResearchBoard } from "../../lib/route-access";
import { AuthoredBooks } from "../results/BooksPage";
import { AuthorPublications } from "../results/PublicationsPage";
import { CreateTaskDialog } from "../tasks/CreateTaskDialog";
import { MembershipDialog } from "./MembershipDialog";
import { InvitationPanel } from "./InvitationPanel";
import { ThesisRecord } from "./ThesisRecord";
import { PersonEditorDialog } from "./PersonEditorDialog";
import { ResearchHistory } from "./ResearchHistory";
import { StudentActivity } from "./StudentActivity";
import { useDetailBreadcrumb } from "../../layout/breadcrumbs";
import { useStudentDirectory } from "./StudentDirectory";
import { getDirection, getPerson, researchAgendaHref, type Direction } from "./queries";

export function PersonDetailPage({ personId }: { personId: string }) {
  const { session, refreshSession } = useSession();
  const { invalidate: invalidateStudentDirectory } = useStudentDirectory();
  const toast = useToast();
  const [person, setPerson] = React.useState<PersonView>();
  const [advisor, setAdvisor] = React.useState<PersonView>();
  const [direction, setDirection] = React.useState<Direction>();
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState<string>();
  const [edit, setEdit] = React.useState(false);
  const [creatingTask, setCreatingTask] = React.useState(false);
  const [membership, setMembership] = React.useState<PersonView>();
  const [revision, setRevision] = React.useState(0);
  const actor = session?.effective;
  const canManageGroup = actor?.kind === "advisor" || Boolean(actor?.roles.includes("admin"));

  React.useEffect(() => {
    const request = new AbortController();
    const { signal } = request;
    setLoading(true);
    setError(undefined);
    setAdvisor(undefined);
    setDirection(undefined);
    async function load() {
      try {
        const result = await getPerson(personId, signal);
        if (signal.aborted) return;
        setPerson(result.data);
        if (!result.data) {
          setError(errorMessage(result.error, "无法读取成员档案"));
          return;
        }
        const { advisorId, directionId } = result.data;
        const [advisorResult, directionResult] = await Promise.all([
          advisorId ? getPerson(advisorId, signal) : null,
          directionId ? getDirection(directionId, signal) : null,
        ]);
        if (!signal.aborted) {
          setAdvisor(advisorResult?.data);
          setDirection(directionResult?.data);
        }
      } catch {
        if (!signal.aborted) setError("无法读取成员档案");
      } finally {
        if (!signal.aborted) setLoading(false);
      }
    }
    void load();
    return () => request.abort();
  }, [personId, revision]);

  async function remove() {
    if (!person) return;
    setError(undefined);
    try {
      const response = await api.DELETE("/api/people/{personId}", {
        params: { path: { personId }, query: { version: person.version }, header: originHeader() },
      });
      if (response.response.status === 204) {
        invalidateStudentDirectory();
        toast.success({ title: "人员档案已删除" });
        navigate(actor?.roles.includes("admin") ? "/people" : "/students");
      } else {
        setError(errorMessage(response.error, "无法删除档案"));
      }
    } catch {
      setError("无法删除档案");
    }
  }

  const showActions = Boolean(person && !loading && person.id === personId.toLowerCase());
  useDetailBreadcrumb(showActions ? person?.name : undefined);
  return (
    <PageLayout title={showActions ? person?.name : "成员档案"} bordered={false}
      actions={showActions && (
        <div className="lt-row">
          {person && (
            <Button variant="outline" onClick={() => navigate(`/people/${person.id}/achievements`)}>
              学术成果主页
            </Button>
          )}
          {person?.kind === "student" && person.inGroup && canManageGroup && session?.access === "full" && (
            <Button variant="outline" onClick={() => setCreatingTask(true)}>交办任务</Button>
          )}
          {person?.kind === "student" && person.inGroup && canUseResearchBoard(session) && (
            <Link href={researchAgendaHref(person.id)}>加入组会议程</Link>
          )}
          {person?.actions.includes("edit_person") && (
            <Button variant="solid" tone="accent" onClick={() => { setError(undefined); setEdit(true); }}>编辑档案</Button>
          )}
          {person && (person.actions.includes("record_departure") || person.actions.includes("reinstate_member")) && (
            <Button variant="outline" onClick={() => setMembership(person)}>{person.inGroup ? "办理离组" : "恢复在组"}</Button>
          )}
          {person?.actions.includes("delete_person") && (
            <ConfirmDialog title={`删除「${person.name}」的档案？`} confirmText="删除" danger onConfirm={remove}
              trigger={<Button variant="outline" tone="danger">删除档案</Button>} />
          )}
        </div>
      )}>
      <div className="lt-stack">
        {error && <Alert tone="error" title={error} />}
        {loading ? <Spinner label="加载成员档案" /> : person && (
          <Card>
            <PropertyList>
              {person.portraitFileId && (
                <PropertyItem label="肖像">
                  <img src={`/api/files/${person.portraitFileId}`} alt={`${person.name}的肖像`}
                    style={{ width: 96, height: 96, objectFit: "cover", borderRadius: "50%" }} />
                </PropertyItem>
              )}
              {person.kind !== "external" && actor?.roles.includes("admin") && (
                <PropertyItem label="人员标识"><Text code copyable={{ text: person.id }}>{person.id}</Text></PropertyItem>
              )}
              <PropertyItem label="类别">{KIND_LABELS[person.kind]}</PropertyItem>
              {person.nameEn && <PropertyItem label="英文姓名">{person.nameEn}</PropertyItem>}
              {person.kind === "external" ? (
                <>
                  <PropertyItem label="署名单位">{person.affiliation ?? "—"}</PropertyItem>
                  <PropertyItem label="人员标识"><Text code copyable={{ text: person.id }}>{person.id}</Text></PropertyItem>
                </>
              ) : (
                <PropertyItem label="在组状态">
                  <Tag tone={person.inGroup ? "success" : "neutral"}>{person.inGroup ? "在组" : person.departure?.kind === "graduated" ? "已毕业" : "已离组"}</Tag>
                </PropertyItem>
              )}
              {person.departure && <>
                <PropertyItem label="办理时间">{beijingTime(person.departure.recordedAt, true)}</PropertyItem>
                {person.departure.note && <PropertyItem label="办理说明">{person.departure.note}</PropertyItem>}
              </>}
              {person.kind === "student" && (
                <>
                  <PropertyItem label="指导导师">
                    {advisor ? <Link href={`/people/${advisor.id}`}>{advisor.name}</Link> : "—"}
                  </PropertyItem>
                  <PropertyItem label="研究方向">
                    {direction ? <Link href={`/directions/${direction.id}`}>{direction.name}</Link> : "—"}
                  </PropertyItem>
                  <PropertyItem label="学位">{person.degree ? DEGREE_LABELS[person.degree] : "—"}</PropertyItem>
                  <PropertyItem label="入学年月">{person.enrollmentMonth ?? "—"}</PropertyItem>
                </>
              )}
              {person.private && (
                <>
                  {person.kind !== "external" && <PropertyItem label="登录邮箱">{person.private.loginEmail ?? "—"}</PropertyItem>}
                  {person.kind === "student" && <PropertyItem label="学号">{person.private.studentNumber ?? "—"}</PropertyItem>}
                  {(person.kind !== "external" || person.private.phone) && <PropertyItem label="手机号">{person.private.phone ?? "—"}</PropertyItem>}
                  {(person.kind !== "external" || person.private.homeAddress) && <PropertyItem label="家庭住址">{person.private.homeAddress ?? "—"}</PropertyItem>}
                </>
              )}
            </PropertyList>
          </Card>
        )}
        {showActions && person?.kind === "student"
          && (canUseResearchBoard(session) || (canUseMyResearch(session) && actor?.personId === person.id)) && (
            <ResearchHistory personId={person.id} />
          )}
        {showActions && person && <AuthorPublications authorId={person.id} />}
        {showActions && <AuthoredBooks personId={personId} />}
        {showActions && person?.kind === "student" && (canManageGroup || person.id === actor?.personId) && (
          <ThesisRecord personId={personId} revision={revision} />
        )}
        {showActions && person?.kind === "student" && <StudentActivity personId={personId} />}
        {person && !loading && person.kind !== "external" && actor?.roles.includes("admin") && (
          <InvitationPanel person={person} />
        )}
      </div>
      {membership && <MembershipDialog person={membership} onClose={() => setMembership(undefined)} onSaved={() => {
        setMembership(undefined);
        setRevision((value) => value + 1);
        invalidateStudentDirectory();
        toast.success({ title: membership.inGroup ? "已办理离组" : "已恢复在组" });
        if (membership.id === actor?.personId) void refreshSession();
      }} />}
      {creatingTask && showActions && person && <CreateTaskDialog assigneeId={person.id} preferMainTopic
        onClose={() => setCreatingTask(false)} onSaved={({ task }) => navigate(`/tasks/${task.id}`)} />}
      {edit && person && (
        <PersonEditorDialog person={person} canManageGroup={canManageGroup} onClose={() => setEdit(false)} onSaved={(updated) => {
          setPerson(updated);
          setEdit(false);
          setRevision((value) => value + 1);
          invalidateStudentDirectory();
          toast.success({ title: "人员档案已更新" });
          if (updated.id === actor?.personId) void refreshSession();
        }} />
      )}
    </PageLayout>
  );
}
