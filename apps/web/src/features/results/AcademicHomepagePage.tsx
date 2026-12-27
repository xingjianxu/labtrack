import { useEffect, useState } from "react";
import {
  Alert,
  Button,
  Card,
  Empty,
  InlineList,
  List,
  ListItem,
  PageLayout,
  RadioGroup,
  Spinner,
  Tag,
  Text,
} from "@bixlab/mtone";
import { PageLink as Link } from "../../lib/page-link";
import { DEGREE_LABELS, errorMessage, KIND_LABELS } from "../../lib/api";
import { navigate } from "../../lib/navigation";
import { profile } from "../../lib/route-meta";
import { canUseJournals } from "../../lib/route-access";
import { useDetailBreadcrumb } from "../../layout/breadcrumbs";
import { navigationRoutes, personalHome } from "../../layout/navigation-routes";
import { useSession } from "../auth/session";
import { StudentProfileCard } from "../people/StudentDirectory";
import { formatApaCitationSegments } from "./apa-citation";
import { getPersonAchievements, type PersonAchievements } from "./queries";

type PaperScope = "first_or_corresponding" | "all";
type ProjectScope = "leader" | "all";

const paperScopeOptions = [
  { value: "first_or_corresponding", label: "第一或通讯" },
  { value: "all", label: "所有参与" },
];

const projectScopeOptions = [
  { value: "leader", label: "主持" },
  { value: "all", label: "所有" },
];

type AcademicPaper = PersonAchievements["publications"][number];

function PaperApaCitation({ paper, ownerId }: { paper: AcademicPaper; ownerId: string }) {
  const segments = formatApaCitationSegments(paper);
  let offset = 0;
  return (
    <span className="lt-citation-text">
      {segments.map((segment) => {
        const key = `${segment.kind}:${offset}`;
        offset += segment.text.length;
        switch (segment.kind) {
          case "text":
            return <span key={key}>{segment.text}</span>;
          case "italic":
            return <em key={key}>{segment.text}</em>;
          case "title":
            return paper.canViewDetail ? (
              <Link key={key} href={`/publications/${paper.id}`}>
                {segment.text}
              </Link>
            ) : (
              <span key={key}>{segment.text}</span>
            );
          case "doi":
            return (
              <Link key={key} href={segment.href} target="_blank" rel="noopener noreferrer">
                {segment.text}
              </Link>
            );
          case "author": {
            const isOwner = segment.personId === ownerId;
            const authorLabel = isOwner ? <Text strong>{segment.text}</Text> : segment.text;
            const fallback = isOwner ? (
              authorLabel
            ) : (
              <Link href={`/people/${segment.personId}/achievements`}>{segment.text}</Link>
            );
            return (
              <span key={key}>
                <StudentProfileCard
                  personId={segment.personId}
                  name={segment.text}
                  label={authorLabel}
                  fallback={fallback}
                />
                {segment.corresponding && (
                  <sup
                    role="img"
                    aria-label="通讯作者"
                    title="通讯作者"
                    className={isOwner ? "lt-citation-sup--strong" : undefined}
                  >
                    *
                  </sup>
                )}
              </span>
            );
          }
        }
      })}
    </span>
  );
}

export function AcademicHomepagePage({ personId }: { personId: string }) {
  const { session } = useSession();
  const [data, setData] = useState<PersonAchievements>();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string>();
  const [paperScope, setPaperScope] = useState<PaperScope>("first_or_corresponding");
  const [projectScope, setProjectScope] = useState<ProjectScope>("leader");

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    setLoading(true);
    setError(undefined);
    setData(undefined);
    setPaperScope("first_or_corresponding");
    setProjectScope("leader");
    void getPersonAchievements(personId, signal)
      .then((response) => {
        if (signal.aborted) return;
        if (response.data) {
          setData(response.data);
        } else {
          setError(errorMessage(response.error, "无法读取个人学术成果"));
        }
      })
      .catch(() => {
        if (!signal.aborted) setError("无法读取个人学术成果");
      })
      .finally(() => {
        if (!signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [personId]);

  const normalizedPersonId = personId.toLowerCase();
  const viewerId = session?.effective.personId;
  const isOwnHome = viewerId === normalizedPersonId;
  const person = !loading && data?.person.id === normalizedPersonId ? data.person : undefined;
  const title = isOwnHome ? personalHome : { label: person ? `${person.name}的学术成果` : "个人学术成果" };
  const parent = session?.access === "departed_read_only"
    ? profile
    : session?.effective.roles.includes("admin") ? navigationRoutes.people : navigationRoutes.students;
  useDetailBreadcrumb(title, isOwnHome ? undefined : parent);

  const publications = data
    ? paperScope === "first_or_corresponding"
      ? data.publications.filter((paper) => paper.isFirstOrCorresponding)
      : data.publications
    : [];

  const projects = data
    ? projectScope === "leader"
      ? data.projects.filter((project) => project.isLeader)
      : data.projects
    : [];

  const books = data?.books ?? [];

  return (
    <PageLayout
      title={
        !isOwnHome && person ? (
          <>
            <StudentProfileCard personId={person.id} name={person.name} />
            的学术成果
          </>
        ) : (
          title.label
        )
      }
      bordered={false}
      description={person && (
        <Text muted className="lt-achievement-meta">
          <InlineList>
            <span>{KIND_LABELS[person.kind]}</span>
            {person.kind !== "external" && (
              <Tag tone={person.inGroup ? "success" : "neutral"}>
                {person.inGroup ? "在组" : "已离组"}
              </Tag>
            )}
            {person.kind === "external" && person.affiliation && <span>{person.affiliation}</span>}
            {person.degree && <span>{DEGREE_LABELS[person.degree]}</span>}
            {person.enrollmentMonth && <span>{person.enrollmentMonth.slice(0, 4)} 级</span>}
            {person.advisorName && <span>导师 {person.advisorName}</span>}
            {person.directionName && <span>{person.directionName}</span>}
          </InlineList>
        </Text>
      )}
      actions={
        <>
          {person && session?.access === "full" && (
            <Button variant="outline" onClick={() => navigate(`/people/${person.id}`)}>
              查看档案
            </Button>
          )}
          {person?.kind === "student" && canUseJournals(session)
            && (isOwnHome || session?.effective.kind === "advisor") && (
              <Button variant="outline" onClick={() => {
                navigate(navigationRoutes.journals.href + "?" + new URLSearchParams({ studentId: person.id }));
              }}>{navigationRoutes.journals.label}</Button>
            )}
          {isOwnHome && (
            <Button variant="outline" onClick={() => navigate(navigationRoutes.evidence.href)}>
              {navigationRoutes.evidence.label}
            </Button>
          )}
        </>
      }
    >
      <div className="lt-stack">
        {error && <Alert tone="error" title={error} />}
        {loading ? (
          <Spinner label="加载个人学术成果" />
        ) : (
          data && person && (
            <>
              <Card
                title="论文"
                extra={
                  <RadioGroup
                    label="论文范围"
                    variant="segmented"
                    size="sm"
                    value={paperScope}
                    onValueChange={(value) => setPaperScope(value as PaperScope)}
                    options={paperScopeOptions}
                  />
                }
              >
                {publications.length === 0 ? (
                  <Empty title={paperScope === "first_or_corresponding" ? "暂无第一或通讯作者论文" : "暂无论文"} />
                ) : (
                  <List as="ol" className="lt-achievement-list" aria-label="论文列表">
                    {publications.map((paper) => (
                      <ListItem key={paper.id} className="lt-achievement-citation-item">
                        <PaperApaCitation paper={paper} ownerId={person.id} />
                      </ListItem>
                    ))}
                  </List>
                )}
              </Card>

              <Card
                title="项目"
                extra={
                  <RadioGroup
                    label="项目范围"
                    variant="segmented"
                    size="sm"
                    value={projectScope}
                    onValueChange={(value) => setProjectScope(value as ProjectScope)}
                    options={projectScopeOptions}
                  />
                }
              >
                {projects.length === 0 ? (
                  <Empty title={projectScope === "leader" ? "暂无主持项目" : "暂无项目"} />
                ) : (
                  <List as="ol" className="lt-achievement-list" aria-label="项目列表">
                    {projects.map((project) => (
                      <ListItem key={project.id} className="lt-achievement-citation-item">
                        <span className="lt-citation-text">
                          {project.fundingSource && `${project.fundingSource}, `}
                          {project.canViewDetail ? (
                            <Link href={`/projects/${project.id}`}>{project.title}</Link>
                          ) : (
                            <span>{project.title}</span>
                          )}
                          {project.fundingNumber && `（${project.fundingNumber}）`}
                          {project.isLeader ? ", 主持" : ", 参与"}
                          {project.startMonth && (
                            <>
                              {", "}
                              <time dateTime={project.startMonth}>
                                {`${project.startMonth.slice(0, 4)}年${Number(project.startMonth.slice(5))}月`}
                              </time>
                            </>
                          )}
                          {project.isCompleted ? ", 已结题" : ", 在研"}
                        </span>
                      </ListItem>
                    ))}
                  </List>
                )}
              </Card>

              <Card title="著作">
                {books.length === 0 ? (
                  <Empty title="暂无著作" />
                ) : (
                  <List as="ol" className="lt-achievement-list" aria-label="著作列表">
                    {books.map((book) => (
                      <ListItem key={book.id} className="lt-achievement-citation-item">
                        <span className="lt-citation-text">
                          {book.canViewDetail ? (
                            <Link href={`/books/${book.id}`}>《{book.title}》</Link>
                          ) : (
                            <span>《{book.title}》</span>
                          )}
                          {book.authors.map((author, index) => {
                            const name = author.id === viewerId ? <Text strong>{author.name}</Text> : author.name;
                            const fallback = author.id === person.id ? name : (
                              <Link href={`/people/${author.id}/achievements`}>{name}</Link>
                            );
                            return (
                              <span key={author.id}>
                                {index === 0 ? ", " : "、"}
                                <StudentProfileCard
                                  personId={author.id}
                                  name={author.name}
                                  label={name}
                                  fallback={fallback}
                                />
                              </span>
                            );
                          })}
                          {`, ${book.publisher}`}
                          {book.publicationMonth && (
                            <>
                              {", "}
                              <time dateTime={book.publicationMonth}>
                                {`${book.publicationMonth.slice(0, 4)}年${Number(book.publicationMonth.slice(5))}月`}
                              </time>
                            </>
                          )}
                          {book.isbn && `, ISBN: ${book.isbn}`}
                        </span>
                      </ListItem>
                    ))}
                  </List>
                )}
              </Card>
            </>
          )
        )}
      </div>
    </PageLayout>
  );
}
