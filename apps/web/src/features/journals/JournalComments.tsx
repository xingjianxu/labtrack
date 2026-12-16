import { useRef, useState } from "react";
import { Alert, Button, Input, Tag } from "@bixlab/mtone";
import { CornerDownRight, MessageSquareText } from "lucide-react";
import { StudentProfileCard } from "../people/StudentDirectory";
import { journalDateTime, type JournalComment } from "./queries";

export function JournalComments({ id, comments, studentId, actorId, advisor, busy, submit }: {
  id: string;
  comments: JournalComment[];
  studentId: string;
  actorId: string;
  advisor: boolean;
  busy: boolean;
  submit: (text: string, replyTo?: string) => Promise<string | undefined>;
}) {
  const [replyTo, setReplyTo] = useState<string>();
  const [text, setText] = useState("");
  const [error, setError] = useState<string>();
  const textarea = useRef<HTMLTextAreaElement>(null);
  const byId = new Map(comments.map((comment) => [comment.id, comment]));
  const replyingTo = replyTo ? byId.get(replyTo) : undefined;

  async function send() {
    if (busy || !text.trim() || (!advisor && !replyTo)) return;
    const error = await submit(text.trim(), replyTo);
    setError(error);
    if (!error) {
      setText("");
      setReplyTo(undefined);
    }
  }

  return (
    <section id={id} className="journal-comments" aria-labelledby={id + "-title"}>
      <h3 id={id + "-title"}><MessageSquareText size={17} aria-hidden="true" /> 留言
        {comments.length > 0 && <Tag size="sm">{comments.length}</Tag>}
      </h3>
      {comments.length === 0 ? <p className="journal-muted">暂无导师留言</p> : (
        <ul className="journal-comment-list">
          {comments.map((comment) => {
            const parent = comment.replyTo ? byId.get(comment.replyTo) : undefined;
            const canReply = advisor ? comment.authorId === studentId : comment.authorId !== actorId;
            return (
              <li key={comment.id}>
                <div className="lt-row lt-row--between">
                  <div className="lt-row">
                    <strong>
                      {comment.authorId === studentId
                        ? <StudentProfileCard personId={studentId} name={comment.authorName} showAvatar={false} />
                        : comment.authorName}
                    </strong>
                    <time dateTime={comment.createdAt}>{journalDateTime.format(new Date(comment.createdAt))}</time>
                  </div>
                  {canReply && <Button variant="ghost" size="sm" disabled={busy} onClick={() => {
                    setError(undefined);
                    setReplyTo(comment.id);
                    window.requestAnimationFrame(() => textarea.current?.focus());
                  }}>回复</Button>}
                </div>
                {parent && <blockquote><CornerDownRight size={14} aria-hidden="true" />{parent.text}</blockquote>}
                <p>{comment.text}</p>
              </li>
            );
          })}
        </ul>
      )}
      {(advisor || replyingTo) && <form className="journal-compose" onSubmit={(event) => {
        event.preventDefault();
        void send();
      }}>
        {replyingTo && <div className="lt-row lt-row--between">
          <span>回复 {replyingTo.authorName}</span>
          <Button size="sm" variant="ghost" disabled={busy} onClick={() => {
            setReplyTo(undefined);
            setText("");
            setError(undefined);
          }}>取消回复</Button>
        </div>}
        {error && <Alert tone="error" title={error} />}
        <Input.TextArea
          ref={textarea} aria-label={replyingTo ? "回复内容" : "留言内容"}
          placeholder={replyingTo ? "写下回复…" : "给学生留言…"}
          value={text} maxLength={4000} disabled={busy}
          onChange={(event) => setText(event.target.value)}
        />
        <Button type="submit" className="journal-compose-send" tone="accent" size="sm" disabled={busy || !text.trim()}>
          {replyingTo ? "发送回复" : "发送留言"}
        </Button>
      </form>}
    </section>
  );
}
