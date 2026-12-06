import { useEffect, useState } from "react";
import {
  Alert,
  Button,
  Card,
  Empty,
  InlineList,
  Link,
  List,
  ListItem,
  PageLayout,
  RadioGroup,
  Spinner,
  Tag,
  Text,
} from "@bixlab/mtone";
import { DEGREE_LABELS, errorMessage, KIND_LABELS } from "../../lib/api";
import { navigate } from "../../lib/navigation";
import { profile } from "../../lib/route-meta";
import { useDetailBreadcrumb } from "../../layout/breadcrumbs";
import { navigationRoutes, personalHome } from "../../layout/navigation-routes";
import { useSession } from "../auth/session";
import { bookKindLabels } from "./BookDialog";
import { getPersonAchievements, type PersonAchievements } from "./queries";

type PaperScope = "first_or_corresponding" | "all";
type ProjectScope = "leader" | "all";

const paperScopeOptions = [
  { value: "first_or_corresponding", label: "第一或通讯" },
  { value: "all", label: "所有参与" },
];

const projectScopeOptions = [
  { value: "leader", label: "主持" },
  { value: "all", label: "所有参与" },
];

const paperStatusLabels = { accepted: "已录用", published: "已发表" } as const;
const paperStatusTones = { accepted: "info", published: "success" } as const;
const bookKindTones = { monograph: undefined, textbook: "info" } as const;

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
  const isOwnHome = session?.effective.personId === normalizedPersonId;
  const person = !loading && data?.person.id === normalizedPersonId ? data.person : undefined;
  const title = isOwnHome ? personalHome.label : person ? `${person.name}的学术成果` : "个人学术成果";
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
      title={title}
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
                      <ListItem key={paper.id} className="lt-achievement-item">
                        <div className="lt-publication-row">
                          <div className="lt-publication-copy">
                            {paper.canViewDetail ? (
                              <Link href={`/publications/${paper.id}`}>
                                <Text strong>{paper.title}</Text>
                              </Link>
                            ) : (
                              <Text strong>{paper.title}</Text>
                            )}
                            <Text muted className="lt-publication-byline">
                              <InlineList>
                                <span>
                                  {paper.authors.map((author, index) => (
                                    <span key={author.personId}>
                                      {index > 0 && "、"}
                                      {author.personId === person.id ? (
                                        <Text strong>{author.name}</Text>
                                      ) : (
                                        <Link href={`/people/${author.personId}/achievements`}>{author.name}</Link>
                                      )}
                                      {author.corresponding && (
                                        <sup role="img" aria-label="通讯作者" title="通讯作者">*</sup>
                                      )}
                                    </span>
                                  ))}
                                </span>
                                {paper.venueLabel && <span>{paper.venueLabel.toUpperCase()}</span>}
                                {paper.publicationMonth && (
                                  <time dateTime={paper.publicationMonth}>{paper.publicationMonth}</time>
                                )}
                              </InlineList>
                            </Text>
                          </div>
                          <Tag tone={paperStatusTones[paper.status]}>{paperStatusLabels[paper.status]}</Tag>
                        </div>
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
                      <ListItem key={project.id} className="lt-achievement-item">
                        <div className="lt-publication-row">
                          <div className="lt-publication-copy">
                            {project.canViewDetail ? (
                              <Link href={`/projects/${project.id}`}>
                                <Text strong>{project.title}</Text>
                              </Link>
                            ) : (
                              <Text strong>{project.title}</Text>
                            )}
                            <Text muted className="lt-publication-byline">
                              <InlineList>
                                <span>
                                  负责人{" "}
                                  {project.leader.id === person.id ? (
                                    <Text strong>{project.leader.name}</Text>
                                  ) : (
                                    <Link href={`/people/${project.leader.id}/achievements`}>{project.leader.name}</Link>
                                  )}
                                </span>
                                {project.fundingSource && <span>{project.fundingSource}</span>}
                                {project.fundingNumber && <span>{project.fundingNumber}</span>}
                                {(project.startMonth || project.endMonth) && (
                                  <span>
                                    {project.startMonth && (
                                      <time dateTime={project.startMonth}>{project.startMonth}</time>
                                    )}
                                    {project.startMonth && project.endMonth && " – "}
                                    {!project.startMonth && project.endMonth && "至 "}
                                    {project.endMonth && (
                                      <time dateTime={project.endMonth}>{project.endMonth}</time>
                                    )}
                                  </span>
                                )}
                              </InlineList>
                            </Text>
                          </div>
                          <Tag tone={project.isLeader ? "info" : "neutral"}>
                            {project.isLeader ? "主持" : "参与"}
                          </Tag>
                        </div>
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
                      <ListItem key={book.id} className="lt-achievement-item">
                        <div className="lt-publication-row">
                          <div className="lt-publication-copy">
                            {book.canViewDetail ? (
                              <Link href={`/books/${book.id}`}>
                                <Text strong>{book.title}</Text>
                              </Link>
                            ) : (
                              <Text strong>{book.title}</Text>
                            )}
                            <Text muted className="lt-publication-byline">
                              <InlineList>
                                <span>
                                  {book.authors.map((author, index) => (
                                    <span key={author.id}>
                                      {index > 0 && "、"}
                                      {author.id === person.id ? (
                                        <Text strong>{author.name}</Text>
                                      ) : (
                                        <Link href={`/people/${author.id}/achievements`}>{author.name}</Link>
                                      )}
                                    </span>
                                  ))}
                                </span>
                                <span>{book.publisher}</span>
                                {book.publicationMonth && (
                                  <time dateTime={book.publicationMonth}>{book.publicationMonth}</time>
                                )}
                              </InlineList>
                            </Text>
                          </div>
                          <Tag tone={bookKindTones[book.kind]}>{bookKindLabels[book.kind]}</Tag>
                        </div>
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
