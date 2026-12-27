import { Card, Icon, Tag, Text } from "@bixlab/mtone";
import { CalendarClock, ListChecks, MessagesSquare, Target } from "lucide-react";
import "../research/research.css";
import { useSession } from "../auth/session";
import { PageLink as Link } from "../../lib/page-link";
import { meetingDecisionLabels } from "../meetings/MeetingActions";
import { thisPlanWeek } from "../planning/queries";
import { resultLabels } from "../planning/WeekPlan";
import { reportHref } from "../reports/queries";
import { confirmationLabels, dispositionLabels, statusLabels } from "../tasks/TaskFields";
import { TopicState } from "../topics/TopicsPage";
import type { ResearchOverviewData } from "./queries";

function decisionResult(item: ResearchOverviewData["lastDecisions"][number]) {
  if (item.disposition !== "active") return dispositionLabels[item.disposition];
  if (item.confirmation === "declined") return confirmationLabels.declined;
  return statusLabels[item.status];
}

export function ResearchOverview({ personId, overview }: {
  personId: string;
  overview: ResearchOverviewData;
}) {
  const { session } = useSession();
  const { weekItems, upcoming, feedback, lastDecisions, topics } = overview;
  const plans = `/planning?${new URLSearchParams({ studentId: personId, weekStart: weekItems[0]?.weekStart ?? thisPlanWeek() })}`;
  const ownTopics = topics.filter(({ role }) => role !== "collaborator");
  const sharedTopics = topics.filter(({ role }) => role === "collaborator");

  return (
    <section aria-label="科研概览" className="lt-stack">
      <div className="lt-research-overview-grid">
        <Card className="lt-research-upcoming" size="small" role="region" aria-label="到期任务"
          title={<span className="lt-research-card-title"><Icon icon={CalendarClock} />到期任务</span>}
          extra={session?.effective.personId === personId && <Link href="/tasks">全部任务</Link>}>
          {upcoming.length ? <ul className="lt-research-task-list">
            {upcoming.map((item) => <li key={item.id}>
              <Link href={`/tasks/${item.id}`}>{item.title}</Link>
              <div className="lt-research-board-flags">
                <Tag size="sm">{statusLabels[item.status]}</Tag>
                {item.overdue && <Tag size="sm" tone="error">已超期</Tag>}
                {item.confirmation === "pending" && <Tag size="sm" tone="warning">{confirmationLabels.pending}</Tag>}
              </div>
              <Text muted={!item.overdue} type={item.overdue ? "danger" : undefined}>{item.dueDate ?? "未设截止日"}</Text>
            </li>)}
          </ul> : <Text muted>暂无未结任务</Text>}
        </Card>
        <Card size="small" role="region" aria-label="本周计划"
          title={<span className="lt-research-card-title"><Icon icon={ListChecks} />本周计划</span>}
          extra={<Link href={plans}>查看周计划</Link>}>
          {weekItems.length ? <ul className="lt-stack lt-stack--sm lt-research-plan-list">
            {weekItems.map((item) => <li key={item.id} className="lt-row">
              <Link href={item.taskId ? `/tasks/${item.taskId}` : plans}>{item.goal}</Link>
              {item.dueDate && <Text muted>{item.dueDate}</Text>}
              {item.result && <Tag size="sm" tone={item.result === "completed" ? "success" : "neutral"}>{resultLabels[item.result]}</Tag>}
              {item.deferred && <Tag size="sm">已暂缓</Tag>}
            </li>)}
          </ul> : <Text muted>暂无本周计划</Text>}
        </Card>
        <Card size="small" role="region" aria-label="导师反馈"
          title={<span className="lt-research-card-title"><Icon icon={MessagesSquare} />导师反馈</span>}
          extra={!feedback.length && <Text muted>暂无反馈</Text>}
          className={feedback.length ? undefined : "lt-research-feedback-empty"}>
          {feedback.length > 0 && <ul className="lt-stack lt-stack--sm lt-research-plan-list">
            {feedback.map((item) => <li key={item.id} className="lt-row">
              <Link href={reportHref(personId, item.weekStart)}>{item.title}</Link>
              <time dateTime={item.date}>{item.date}</time>
            </li>)}
          </ul>}
        </Card>
      </div>
      {lastDecisions.length > 0 && <Card size="small" role="region" aria-label="上次决定" title="上次决定">
        <ul className="lt-stack lt-stack--sm lt-research-plan-list">
          {lastDecisions.map((item) => <li key={item.id} className="lt-stack lt-stack--sm">
            <div className="lt-row" style={{ overflowWrap: "anywhere" }}>
              <Link href={`/presentations/${item.presentationId}`}>{item.date} {meetingDecisionLabels[item.decision]}</Link>
              <Link href={`/tasks/${item.taskId}`}>{item.title}</Link>
              <Tag>{decisionResult(item)}</Tag>
              {item.confirmation === "pending" && <Tag tone="warning">{confirmationLabels.pending}</Tag>}
            </div>
            {item.originalDueDate !== item.dueDate && <div className="lt-row">
              <Text muted>当时截止 {item.originalDueDate ?? "未设"}</Text>
              <Text muted>当前截止 {item.dueDate ?? "未设"}</Text>
            </div>}
            {item.originalDueDate === item.dueDate && item.dueDate && <Text muted>截止 {item.dueDate}</Text>}
          </li>)}
        </ul>
      </Card>}
      {topics.length > 0 && <div className="lt-research-topic-grid">
        {ownTopics.length > 0 && <Card size="small" role="region" aria-label="负责课题" className={ownTopics.length === 1 ? "lt-research-single-topic" : undefined}
          title={<span className="lt-research-card-title"><Icon icon={Target} />负责课题</span>}>
          <ul className="lt-stack lt-stack--sm lt-research-plan-list">
            {ownTopics.map((topic) => <li key={topic.id} className="lt-row" style={{ overflowWrap: "anywhere" }}>
              <Link href={`/topics/${topic.id}`}>{topic.title}</Link>
              {topic.role === "main" && <Tag size="sm" tone="info">主课题</Tag>}
              <TopicState state={topic.state} />
            </li>)}
          </ul>
        </Card>}
        {sharedTopics.length > 0 && <Card size="small" role="region" aria-label="协作课题" title="协作课题">
          <ul className="lt-stack lt-stack--sm lt-research-plan-list">
            {sharedTopics.map((topic) => <li key={topic.id} className="lt-row" style={{ overflowWrap: "anywhere" }}>
              <Link href={`/topics/${topic.id}`}>{topic.title}</Link>
              <TopicState state={topic.state} />
            </li>)}
          </ul>
        </Card>}
      </div>}
    </section>
  );
}
