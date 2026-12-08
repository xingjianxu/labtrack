import { Button, Link, Popover, Text } from "@bixlab/mtone";
import { ContactRound } from "lucide-react";
import { Fragment, type ReactNode } from "react";
import { DEGREE_LABELS, type PersonView } from "../../lib/api";

type PersonProfileCardProps = {
  person: PersonView;
  advisorName?: string;
  directionName?: string;
};

export function PersonProfileCard({ person, advisorName, directionName }: PersonProfileCardProps) {
  const fields: [string, ReactNode][] = [
    ["指导教师", advisorName],
    ["研究方向", person.directionId && directionName
      ? <Link href={`/directions/${person.directionId}`}>{directionName}</Link>
      : null],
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
    <Popover
      title={person.name}
      align="start"
      width={304}
      trigger={
        <Button iconOnly size="sm" variant="ghost" aria-label={`查看${person.name}的资料`} title="查看资料">
          <ContactRound aria-hidden="true" />
        </Button>
      }
      content={
        <dl className="lt-person-profile-fields">
          {fields.map(([label, value]) => (
            <Fragment key={label}>
              <dt><Text muted>{label}</Text></dt>
              <dd>{value ?? "—"}</dd>
            </Fragment>
          ))}
        </dl>
      }
    />
  );
}
