import { createApiClient, type components } from "@labtrack/api-client";

export const api = createApiClient({
  baseUrl: "",
  credentials: "same-origin",
});

export function originHeader() {
  return { Origin: window.location.origin };
}

export type ApiErrorBody = components["schemas"]["ApiError"];
export type SessionInfo = {
  real: ActorInfo;
  effective: ActorInfo;
  access: "full" | "complete_profile" | "departed_read_only";
};
export type ActorInfo = {
  accountId: string;
  personId: string;
  name: string;
  kind: "student" | "advisor" | "staff";
  inGroup: boolean;
  roles: Array<"admin" | "secretary">;
};
export type PersonView = {
  id: string;
  version: number;
  name: string;
  kind: "student" | "advisor" | "staff" | "external";
  inGroup: boolean;
  advisorId: string | null;
  directionId: string | null;
  degree: "bachelor" | "master" | "phd" | null;
  enrollmentMonth: string | null;
  private?: {
    loginEmail: string | null;
    studentNumber: string | null;
    phone: string | null;
    homeAddress: string | null;
  };
  account?: {
    id: string;
    version: number;
    roles: Array<"admin" | "secretary">;
  } | null;
  actions: Array<"open_account" | "manage_roles" | "complete_profile" | "edit_contact">;
};

export type RoleName = "admin" | "secretary";
export type PersonKind = PersonView["kind"];
export type DegreeName = NonNullable<PersonView["degree"]>;

export const KIND_LABELS: Record<PersonKind, string> = {
  student: "学生",
  advisor: "导师",
  staff: "专职人员",
  external: "外部合作者",
};

export const DEGREE_LABELS: Record<DegreeName, string> = {
  bachelor: "本科",
  master: "硕士",
  phd: "博士",
};

export const ROLE_LABELS: Record<RoleName, string> = {
  admin: "系统管理员",
  secretary: "团队秘书",
};

export type PresentationKind = "work" | "literature";

export const PRESENTATION_KIND_LABELS: Record<PresentationKind, string> = {
  work: "工作汇报",
  literature: "文献汇报",
};

export interface MeetingSummary {
  id: string;
  version: number;
  heldDate: string;
  title: string;
  attendeeCount: number;
  attendedCount: number;
  presentationCount: number;
}

export interface MeetingAttendee {
  personId: string;
  name: string;
  kind: PersonKind;
  attended: boolean;
  hasPresentation: boolean;
}

export interface PresentationItem {
  id: string;
  version: number;
  presenterId: string;
  presenterName: string;
  kind: PresentationKind;
  position: number;
  actions: Array<"reorder_presentation" | "delete_presentation">;
}

export interface MeetingDetail {
  id: string;
  version: number;
  heldDate: string;
  title: string;
  attendees: MeetingAttendee[];
  presentations: PresentationItem[];
  actions: Array<"manage_meeting" | "delete_meeting">;
}

export function errorMessage(error: unknown, fallback = "操作失败，请稍后重试"): string {
  if (error && typeof error === "object") {
    const record = error as { message?: unknown; code?: unknown };
    if (typeof record.message === "string" && record.message.trim()) {
      return record.message;
    }
  }
  return fallback;
}

export function errorCode(error: unknown): string | undefined {
  if (error && typeof error === "object") {
    const record = error as { code?: unknown };
    if (typeof record.code === "string") {
      return record.code;
    }
  }
  return undefined;
}
