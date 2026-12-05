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
  access: "full" | "change_password" | "complete_profile" | "departed_read_only";
};
export type ActorInfo = {
  accountId: string;
  personId: string;
  name: string;
  kind: "student" | "advisor" | "staff";
  inGroup: boolean;
  roles: Array<"admin" | "secretary">;
};
export type PersonView = components["schemas"]["PersonView"];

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
  academic_master: "学硕",
  professional_master: "专硕",
  phd: "博士",
};

export const ROLE_LABELS: Record<RoleName, string> = {
  admin: "系统管理员",
  secretary: "团队秘书",
};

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

export function uploadOwnedFile(
  domain: string,
  ownerId: string,
  purpose: string,
  file: File,
  signal?: AbortSignal,
): Promise<UploadedFileMetadata> {
  return writeOwnedFile(
    "POST", `/api/file-owners/${encodeURIComponent(domain)}/${encodeURIComponent(ownerId)}/${encodeURIComponent(purpose)}/files`,
    file, signal,
  );
}

export function replaceOwnedFile(
  domain: string,
  ownerId: string,
  purpose: string,
  fileId: string,
  file: File,
  signal?: AbortSignal,
): Promise<UploadedFileMetadata> {
  return writeOwnedFile(
    "PUT", `/api/file-owners/${encodeURIComponent(domain)}/${encodeURIComponent(ownerId)}/${encodeURIComponent(purpose)}/files/${encodeURIComponent(fileId)}`,
    file, signal,
  );
}

async function writeOwnedFile(
  method: "POST" | "PUT",
  path: string,
  file: File,
  signal?: AbortSignal,
): Promise<UploadedFileMetadata> {
  const resp = await fetch(`${path}?filename=${encodeURIComponent(file.name)}`, {
    method,
    credentials: "same-origin",
    headers: {
      "Content-Type": resolveFileMime(file),
    },
    body: file,
    signal,
  });
  if (!resp.ok) {
    const body = await resp.json().catch(() => null);
    throw new Error(errorMessage(body, method === "POST" ? "上传文件失败" : "替换文件失败"));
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
