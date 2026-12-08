import { Avatar, HoverCard, Link, Text } from "@bixlab/mtone";
import { Fragment, useEffect, useRef, useState, type ReactNode } from "react";
import { DEGREE_LABELS, type PersonView } from "../../lib/api";
import { getPerson } from "./queries";

type PersonProfileCardProps = {
  person: PersonView;
  advisorName?: string;
  directionName?: string;
  showAvatar?: boolean;
};

function PersonProfileAvatar({ id, name }: Pick<PersonView, "id" | "name">) {
  const [portraitFileId, setPortraitFileId] = useState<string>();

  useEffect(() => {
    const request = new AbortController();
    const { signal } = request;
    void getPerson(id, signal).then(
      ({ data }) => {
        if (!signal.aborted) setPortraitFileId(data?.portraitFileId);
      },
      () => {
        // The avatar shows the name fallback when the portrait cannot be read.
      },
    );
    return () => request.abort();
  }, [id]);

  return (
    <Avatar
      name={name}
      alt={`${name}的头像`}
      src={portraitFileId ? `/api/files/${portraitFileId}` : undefined}
      size={32}
    />
  );
}

export function PersonProfileCard({ person, advisorName, directionName, showAvatar = false }: PersonProfileCardProps) {
  const nameLink = useRef<HTMLAnchorElement>(null);
  const directionLink = useRef<HTMLAnchorElement>(null);
  const fields: [string, ReactNode][] = [
    ["指导教师", advisorName],
    ["研究方向", person.directionId && directionName && (
      <Link
        ref={directionLink}
        href={`/directions/${person.directionId}`}
        onKeyDown={(event) => {
          if (event.key === "Tab" || event.key === "Escape") {
            nameLink.current?.focus();
            if (event.key === "Tab" && event.shiftKey) event.preventDefault();
          }
        }}
      >
        {directionName}
      </Link>
    )],
    ["学位", person.degree && DEGREE_LABELS[person.degree]],
    ["入学", person.enrollmentMonth],
  ];
  if (person.private) {
    fields.push(
      ["学号", person.private.studentNumber],
      ["手机号", person.private.phone],
      ["家庭住址", person.private.homeAddress],
    );
  }

  return (
    <HoverCard
      align="start"
      width={304}
      openDelay={0}
      trigger={
        <Link
          ref={nameLink}
          href={`/people/${person.id}`}
          onKeyDown={(event) => {
            const link = directionLink.current;
            if (event.key === "Tab" && !event.shiftKey && link) {
              // HoverCard portals the research link outside the row's tab order.
              link.focus();
              if (link.ownerDocument.activeElement === link) event.preventDefault();
            }
          }}
        >
          {person.name}
        </Link>
      }
      content={
        <div className="lt-stack lt-stack--sm" role="group" aria-label={`${person.name}的资料`}>
          <div className="lt-row">
            {showAvatar && <PersonProfileAvatar key={person.id} id={person.id} name={person.name} />}
            <Text strong>{person.name}</Text>
          </div>
          <dl className="lt-person-profile-fields">
            {fields.map(([label, value]) => (
              <Fragment key={label}>
                <dt><Text muted>{label}</Text></dt>
                <dd>{value ?? "—"}</dd>
              </Fragment>
            ))}
          </dl>
        </div>
      }
    />
  );
}
