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
    enabled?: boolean;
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

export interface PresentationScore {
  value: number;
  version: number;
  updatedByName: string | null;
  updatedAt: string | null;
}

export interface AdvisorNote {
  authorAccountId: string;
  authorName: string;
  content: string;
  updatedAt: string;
  isOwn: boolean;
}

export interface StatsPresentation {
  id: string;
  meetingId: string;
  meetingTitle: string;
  heldDate: string;
  kind: PresentationKind;
  score?: number;
}

export interface MemberMeetingStats {
  personId: string;
  name: string;
  isSelf: boolean;
  effectiveCount: number;
  dates: string[];
  averageScore?: number | null;
  presentations: StatsPresentation[];
}

export interface MeetingStats {
  from: string | null;
  to: string | null;
  members: MemberMeetingStats[];
}

export interface PresentationItem {
  id: string;
  version: number;
  presenterId: string;
  presenterName: string;
  kind: PresentationKind;
  position: number;
  hasEffectiveBody: boolean;
  slideCount: number;
  hasEffectiveMaterial: boolean;
  qaCount: number;
  score?: PresentationScore;
  actions: Array<"edit_material" | "edit_score" | "reorder_presentation" | "delete_presentation">;
}

export interface MeetingDetail {
  id: string;
  version: number;
  heldDate: string;
  title: string;
  minutesVersion: number;
  minutesBlocks: Record<string, unknown>[];
  minutesUpdatedByName: string | null;
  minutesUpdatedAt: string | null;
  attendees: MeetingAttendee[];
  presentations: PresentationItem[];
  actions: Array<"manage_meeting" | "delete_meeting">;
}

export interface PresentationSlide {
  id: string;
  filename: string;
  mediaType: string;
  byteLength: number;
  sha256: string;
  uploaderId: string;
  uploaderName: string;
  uploadedAt: string;
}

export interface PresentationQa {
  id: string;
  question: string;
  answer: string | null;
  createdByName: string;
  createdAt: string;
  updatedByName: string;
  updatedAt: string;
}

export interface PresentationDetail {
  id: string;
  version: number;
  meetingId: string;
  meetingTitle: string;
  meetingHeldDate: string;
  presenterId: string;
  presenterName: string;
  kind: PresentationKind;
  position: number;
  bodyBlocks: Record<string, unknown>[];
  hasEffectiveBody: boolean;
  hasEffectiveMaterial: boolean;
  score?: PresentationScore;
  slides: PresentationSlide[];
  qaItems: PresentationQa[];
  materialUpdatedByName: string | null;
  materialUpdatedAt: string | null;
  actions: Array<"edit_material" | "edit_score" | "view_advisor_notes" | "delete_presentation">;
}

export interface UploadedFileMetadata {
  id: string;
  filename: string;
  mediaType: string;
  byteLength: number;
  sha256: string;
  uploaderId: string;
}

const EXTENSION_MIME: Record<string, string> = {
  pdf: "application/pdf",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  zip: "application/zip",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
};

function resolveFileMime(file: File): string {
  if (file.type) return file.type;
  const ext = file.name.split(".").pop()?.toLowerCase() ?? "";
  return EXTENSION_MIME[ext] ?? "application/octet-stream";
}

export async function uploadOwnedFile(
  domain: string,
  ownerId: string,
  purpose: string,
  file: File,
  signal?: AbortSignal,
): Promise<UploadedFileMetadata> {
  const url = `/api/file-owners/${encodeURIComponent(domain)}/${encodeURIComponent(ownerId)}/${encodeURIComponent(purpose)}/files?filename=${encodeURIComponent(file.name)}`;
  const resp = await fetch(url, {
    method: "POST",
    credentials: "same-origin",
    headers: {
      "Content-Type": resolveFileMime(file),
    },
    body: file,
    signal,
  });
  if (!resp.ok) {
    const body = await resp.json().catch(() => null);
    throw new Error(errorMessage(body, "上传文件失败"));
  }
  return (await resp.json()) as UploadedFileMetadata;
}

export async function unlinkOwnedFile(
  domain: string,
  ownerId: string,
  purpose: string,
  fileId: string,
): Promise<void> {
  const res = await api.DELETE("/api/file-owners/{domain}/{ownerId}/{purpose}/files/{fileId}", {
    params: {
      header: originHeader(),
      path: { domain, ownerId, purpose, fileId },
    },
  });
  if (res.response.status !== 204) {
    throw new Error(errorMessage(res.error, "撤下文件失败"));
  }
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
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
