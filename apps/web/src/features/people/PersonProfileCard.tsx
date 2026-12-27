import { PageLink } from "../../lib/page-link";
import { Avatar, HoverCard, Link, Text } from "@bixlab/mtone";
import { createLink } from "@tanstack/react-router";
import { Fragment, type ReactNode } from "react";
import { DEGREE_LABELS, type PersonView } from "../../lib/api";

const ProfileLink = createLink(Link);

export type PersonProfileCardVariant = "student" | "student-roster" | "user-management";

type PersonProfileCardProps = {
  person: PersonView;
  advisorName?: string;
  directionName?: string;
  variant: PersonProfileCardVariant;
  showAvatar?: boolean;
  label?: ReactNode;
};

export function PersonProfileCard({
  person,
  advisorName,
  directionName,
  variant,
  showAvatar = true,
  label,
}: PersonProfileCardProps) {
  const isUserManagement = variant === "user-management";
  const isStudentRoster = variant === "student-roster";
  const portraitSrc = person.portraitFileId ? `/api/files/${person.portraitFileId}` : undefined;
  const cardPortrait = showAvatar ? (
    <Avatar
      name={person.name}
      alt={`${person.name}的头像`}
      src={portraitSrc}
      size={32}
    />
  ) : null;
  const inlinePortrait = isStudentRoster ? (
    <Avatar
      name={person.name}
      alt=""
      aria-hidden="true"
      src={portraitSrc}
      size={28}
    />
  ) : null;

  const fields: [string, ReactNode][] = [
    ["指导教师", advisorName],
    [
      "研究方向",
      person.directionId && directionName && (
        <PageLink href={`/directions/${person.directionId}`}>{directionName}</PageLink>
      ),
    ],
    ["学位", person.degree && DEGREE_LABELS[person.degree]],
    ["入学", person.enrollmentMonth],
  ];
  if (!isUserManagement) {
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
      trigger={<ProfileLink to="/people/$personId" params={{ personId: person.id }}>{label ?? person.name}</ProfileLink>}
      content={
        <div className="lt-stack lt-stack--sm" role="group" aria-label={`${person.name}的资料`}>
          <div className="lt-row">
            {cardPortrait}
            <Text strong>{person.name}</Text>
            {!isUserManagement && person.nameEn && <Text muted>{person.nameEn}</Text>}
          </div>
          <dl className="lt-person-profile-fields">
            {fields.map(([fieldLabel, value]) => (
              <Fragment key={fieldLabel}>
                <dt><Text muted>{fieldLabel}</Text></dt>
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
      {inlinePortrait}
      {card}
    </span>
  ) : card;
}
