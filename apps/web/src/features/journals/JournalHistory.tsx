import { useState } from "react";
import { Button, Dialog, Empty, Tag, type TagTone } from "@bixlab/mtone";
import type { BlockEditorInput } from "@bixlab/mtone-blockeditor";
import { JournalEntry } from "./JournalEntry";
import { journalDateTime, type JournalDetail, type JournalRequest } from "./queries";

const statusLabels: Record<JournalRequest["status"], [string, TagTone]> = {
  pending: ["待审批", "warning"],
  approved: ["已批准", "success"],
  rejected: ["已拒绝", "error"],
};

export function JournalRequestHistory({ request }: { request: JournalRequest }) {
  const [status, tone] = statusLabels[request.status];
  return (
    <div className="journal-request-history">
      <div className="lt-row">
        <strong>申请修改</strong>
        <time dateTime={request.requestedAt}>{journalDateTime.format(new Date(request.requestedAt))}</time>
        <Tag tone={tone} size="sm">{status}</Tag>
      </div>
      <p>{request.reason}</p>
      {request.decidedAt && (
        <div className="lt-row">
          <span>{request.decidedBy} · {status}</span>
          <time dateTime={request.decidedAt}>{journalDateTime.format(new Date(request.decidedAt))}</time>
        </div>
      )}
      {request.expiresAt && (
        <div>修改截止 <time dateTime={request.expiresAt}>{journalDateTime.format(new Date(request.expiresAt))}</time></div>
      )}
      {request.endedAt && (
        <div>
          {request.endKind === "early" ? "提前结束" : "到期锁定"}{" "}
          <time dateTime={request.endedAt}>{journalDateTime.format(new Date(request.endedAt))}</time>
        </div>
      )}
    </div>
  );
}

export function JournalHistory({ detail, onClose }: { detail: JournalDetail; onClose: () => void }) {
  const [number, select] = useState(detail.versions.at(-1)?.number);
  const version = detail.versions.find((version) => version.number === number);
  const request = version?.requestId && detail.requests.find((item) => item.id === version.requestId);
  const otherRequests = detail.requests.filter((item) => item.id !== version?.requestId);
  return (
    <Dialog open title="修改记录" className="journal-dialog" onOpenChange={(open) => { if (!open) onClose(); }}>
      <div className="lt-stack">
        {detail.versions.length === 0 ? <Empty title="暂无已锁定版本" /> : (
          <div className="lt-row" role="group" aria-label="日志版本">
            {detail.versions.map((item) => (
              <Button key={item.number} size="sm" variant={item.number === number ? "solid" : "outline"}
                aria-pressed={item.number === number} onClick={() => select(item.number)}>
                V{item.number}
              </Button>
            ))}
          </div>
        )}
        {version && (
          <section aria-label={`V${version.number} 正文快照`}>
            <p className="journal-version-date">
              保存于 <time dateTime={version.createdAt}>{journalDateTime.format(new Date(version.createdAt))}</time>
            </p>
            {request && <JournalRequestHistory request={request} />}
            <JournalEntry
              blocks={version.blocks as BlockEditorInput[]} filled editable={false}
              documentKey={`${detail.studentId}:${detail.date}:version:${version.number}`}
            />
          </section>
        )}
        {otherRequests.length > 0 && <section aria-label="修改申请记录" className="lt-stack--sm lt-stack">
          {otherRequests.map((item) => <JournalRequestHistory key={item.id} request={item} />)}
        </section>}
      </div>
    </Dialog>
  );
}
