import { Icon, PageLayout } from "@bixlab/mtone";
import { ClipboardCheck, NotebookPen } from "lucide-react";
import { PageLink as Link } from "../../lib/page-link";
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
        <Link className="lt-research-action" href={reportHref(personId, thisPlanWeek())}>
          <Icon icon={ClipboardCheck} />填写周报
        </Link>
        <Link className="lt-research-action lt-research-action-primary" href="/journals">
          <Icon icon={NotebookPen} />写实验日志
        </Link>
      </div>
    }>
      <div className="lt-stack">
        <ResearchHistory key={personId} personId={personId} />
      </div>
    </PageLayout>
  );
}
