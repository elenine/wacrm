import { getT } from "@/lib/i18n/translate";

const t = getT("LibErrors");

/** 16 MB — matches the per-bucket ceiling on R2 uploads. */
export const MEDIA_MAX_BYTES = 16 * 1024 * 1024;

export const MEDIA_MAX_BYTES_BY_KIND = {
  image: 5 * 1024 * 1024,
  video: 16 * 1024 * 1024,
  audio: 16 * 1024 * 1024,
  document: 16 * 1024 * 1024,
} as const;

export function buildMediaPath(
  accountId: string,
  fileName: string,
  now: number | null = Date.now(),
  subfolder?: string,
): string {
  const hasExt = /\.[^.]+$/.test(fileName);
  const ext = hasExt ? fileName.split(".").pop()!.toLowerCase() : "bin";
  const safeBase =
    fileName
      .replace(/\.[^.]+$/, "")
      .replace(/[^a-zA-Z0-9_-]+/g, "_")
      .slice(0, 40) || "file";
  const dir = subfolder
    ? `account-${accountId}/${subfolder}`
    : `account-${accountId}`;
  const stamp = now === null ? "" : `${now}-`;
  return `${dir}/${stamp}${safeBase}.${ext}`;
}

export interface UploadAccountMediaResult {
  /** Public URL Meta can fetch at send time. */
  publicUrl: string;
  /** Storage object path (account-scoped or user-scoped). */
  path: string;
}

/**
 * Upload a file to Cloudflare R2 via `/api/storage/upload` and return its
 * public URL and relative path.
 */
export async function uploadAccountMedia(
  bucket: string,
  file: File,
): Promise<UploadAccountMediaResult> {
  const form = new FormData();
  form.append("bucket", bucket);
  form.append("file", file);

  const response = await fetch("/api/storage/upload", {
    method: "POST",
    body: form,
  });

  const payload = (await response.json().catch(() => ({}))) as {
    publicUrl?: string;
    path?: string;
    error?: string;
  };

  if (!response.ok || !payload.publicUrl || !payload.path) {
    throw new Error(payload.error || t("upload.uploadFailed"));
  }

  return {
    publicUrl: payload.publicUrl,
    path: payload.path,
  };
}

/**
 * Delete a previously-uploaded object from Cloudflare R2 via `/api/storage/object`.
 */
export async function deleteAccountMedia(
  bucket: string,
  path: string,
): Promise<void> {
  const response = await fetch("/api/storage/object", {
    method: "DELETE",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ bucket, path }),
  });

  if (!response.ok) {
    const payload = (await response.json().catch(() => ({}))) as {
      error?: string;
    };
    throw new Error(payload.error || "Failed to delete media");
  }
}
