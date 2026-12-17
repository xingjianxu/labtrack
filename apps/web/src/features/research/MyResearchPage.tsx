import { Link, PageLayout } from "@bixlab/mtone";
import { canUseMyResearch } from "../../lib/route-access";
import { useSession } from "../auth/session";
import { ResearchHistory } from "../people/ResearchHistory";
import { thisPlanWeek } from "../planning/queries";
import { reportHref } from "../reports/queries";

export function MyResearchPage() {
  const { session } = useSession();
  if (!session || !canUseMyResearch(session)) return null;

  const personId = session.effective.personId;
  return (
    <PageLayout title="我的科研" bordered={false} actions={
      <div className="lt-row">
        <Link href="/journals">写实验日志</Link>
        <Link href="/guidance?compose=1">请求导师帮助</Link>
        <Link href={reportHref(personId, thisPlanWeek())}>填写周报</Link>
      </div>
    }>
      <div className="lt-stack">
        <ResearchHistory key={personId} personId={personId} />
      </div>
    </PageLayout>
  );
}
