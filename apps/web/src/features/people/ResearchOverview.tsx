import { Card, Link, Tag, Text } from "@bixlab/mtone";
import { meetingDecisionLabels } from "../meetings/MeetingActions";
import { thisPlanWeek } from "../planning/queries";
import { resultLabels } from "../planning/WeekPlan";
import { reportHref } from "../reports/queries";
import { confirmationLabels, dispositionLabels, statusLabels } from "../tasks/TaskFields";
import { TopicState } from "../topics/TopicsPage";
import type { ResearchPage } from "./queries";

function decisionResult(item: ResearchPage["overview"]["lastDecisions"][number]) {
  if (item.disposition !== "active") return dispositionLabels[item.disposition];
  if (item.confirmation === "declined") return confirmationLabels.declined;
  return statusLabels[item.status];
}

export function ResearchOverview({ personId, overview }: {
  personId: string;
  overview: ResearchPage["overview"];
}) {
  const { weekItems, upcoming, feedback, lastDecisions, topics } = overview;
  const plans = `/planning?${new URLSearchParams({ studentId: personId, weekStart: weekItems[0]?.weekStart ?? thisPlanWeek() })}`;
  const ownTopics = topics.filter(({ role }) => role !== "collaborator");
  const sharedTopics = topics.filter(({ role }) => role === "collaborator");

  return (
    <section aria-label="科研概览" className="lt-stack">
      <div className="lt-form-grid">
        <Card role="region" aria-label="本周计划" title="本周计划" extra={<Link href={plans}>查看周计划</Link>}>
          {weekItems.length ? <ul className="lt-stack lt-stack--sm">
            {weekItems.map((item) => <li key={item.id} className="lt-row" style={{ overflowWrap: "anywhere" }}>
              <Link href={item.taskId ? `/tasks/${item.taskId}` : plans}>{item.goal}</Link>
              {item.dueDate && <Text muted>{item.dueDate}</Text>}
              {item.result && <Tag tone={item.result === "completed" ? "success" : "neutral"}>{resultLabels[item.result]}</Tag>}
              {item.deferred && <Tag>已暂缓</Tag>}
            </li>)}
          </ul> : <Text muted>暂无本周计划</Text>}
        </Card>
        <Card role="region" aria-label="到期任务" title="到期任务">
          {upcoming.length ? <ul className="lt-stack lt-stack--sm">
            {upcoming.map((item) => <li key={item.id} className="lt-row" style={{ overflowWrap: "anywhere" }}>
              <Link href={`/tasks/${item.id}`}>{item.title}</Link>
              <Text muted>{item.dueDate ?? "未设截止日"}</Text>
              <Tag>{statusLabels[item.status]}</Tag>
              {item.confirmation === "pending" && <Tag tone="warning">{confirmationLabels.pending}</Tag>}
            </li>)}
          </ul> : <Text muted>暂无未结任务</Text>}
        </Card>
        <Card role="region" aria-label="导师反馈" title="导师反馈">
          {feedback.length ? <ul className="lt-stack lt-stack--sm">
            {feedback.map((item) => <li key={`${item.kind}-${item.id}`} className="lt-row">
              <Link href={item.weekStart ? reportHref(personId, item.weekStart) : `/guidance?id=${item.id}`}>{item.title}</Link>
              <time dateTime={item.date}>{item.date}</time>
            </li>)}
          </ul> : <Text muted>暂无反馈</Text>}
        </Card>
      </div>
      {lastDecisions.length > 0 && <Card role="region" aria-label="上次决定" title="上次决定">
        <ul className="lt-stack lt-stack--sm">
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
      {topics.length > 0 && <div className="lt-form-grid">
        {ownTopics.length > 0 && <Card role="region" aria-label="负责课题" title="负责课题">
          <ul className="lt-stack lt-stack--sm">
            {ownTopics.map((topic) => <li key={topic.id} className="lt-row" style={{ overflowWrap: "anywhere" }}>
              <Link href={`/topics/${topic.id}`}>{topic.title}</Link>
              {topic.role === "main" && <Tag>主课题</Tag>}
              <TopicState state={topic.state} />
            </li>)}
          </ul>
        </Card>}
        {sharedTopics.length > 0 && <Card role="region" aria-label="协作课题" title="协作课题">
          <ul className="lt-stack lt-stack--sm">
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
