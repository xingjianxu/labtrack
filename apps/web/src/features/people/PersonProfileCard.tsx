import { Avatar, HoverCard, Link, Text } from "@bixlab/mtone";
import { Fragment, useRef, type ReactNode } from "react";
import { DEGREE_LABELS, type PersonView } from "../../lib/api";

type PersonProfileCardProps = {
  person: PersonView;
  advisorName?: string;
  directionName?: string;
  variant: "student-roster" | "user-management";
};

export function PersonProfileCard({ person, advisorName, directionName, variant }: PersonProfileCardProps) {
  const nameLink = useRef<HTMLAnchorElement>(null);
  const directionLink = useRef<HTMLAnchorElement>(null);
  const isStudentRoster = variant === "student-roster";
  const portrait = (
    <Avatar
      name={person.name}
      alt={isStudentRoster ? "" : `${person.name}的头像`}
      aria-hidden={isStudentRoster || undefined}
      src={person.portraitFileId ? `/api/files/${person.portraitFileId}` : undefined}
      size={isStudentRoster ? 28 : 32}
    />
  );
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
  if (isStudentRoster) {
    fields.unshift(["在读状态", person.inGroup ? "在读" : "已毕业 / 离组"]);
  } else if (person.private) {
    fields.push(
      ["学号", person.private.studentNumber],
      ["手机号", person.private.phone],
      ["家庭住址", person.private.homeAddress],
    );
  }

  const card = (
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
            {!isStudentRoster && portrait}
            <Text strong>{person.name}</Text>
            {isStudentRoster && person.nameEn && <Text muted>{person.nameEn}</Text>}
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

  return isStudentRoster ? (
    <span className="lt-student-name">
      {portrait}
      {card}
    </span>
  ) : card;
}
