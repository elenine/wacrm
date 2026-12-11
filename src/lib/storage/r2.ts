import { getMediaBucket, getPublicSiteUrl, getR2PublicUrl } from "@/lib/env";

export const STORAGE_BUCKETS = ["avatars", "flow-media", "chat-media"] as const;
export type StorageBucket = (typeof STORAGE_BUCKETS)[number];

export interface BucketPolicy {
  maxBytes: number;
  allowedMimeTypes: ReadonlySet<string>;
}

const DOCUMENT_MIME_TYPES = [
  "application/pdf",
  "application/vnd.ms-powerpoint",
  "application/msword",
  "application/vnd.ms-excel",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  "text/plain",
];

export const BUCKET_POLICIES: Record<StorageBucket, BucketPolicy> = {
  avatars: {
    maxBytes: 2 * 1024 * 1024, // 2 MB
    allowedMimeTypes: new Set([
      "image/png",
      "image/jpeg",
      "image/webp",
      "image/gif",
    ]),
  },
  "flow-media": {
    maxBytes: 16 * 1024 * 1024, // 16 MB
    allowedMimeTypes: new Set([
      "image/png",
      "image/jpeg",
      "image/webp",
      "video/mp4",
      "video/3gpp",
      ...DOCUMENT_MIME_TYPES,
    ]),
  },
  "chat-media": {
    maxBytes: 16 * 1024 * 1024, // 16 MB
    allowedMimeTypes: new Set([
      "image/png",
      "image/jpeg",
      "image/webp",
      "image/gif",
      "video/mp4",
      "video/3gpp",
      "video/3gp",
      "video/quicktime",
      "audio/ogg",
      "audio/mpeg",
      "audio/aac",
      "audio/mp4",
      "audio/amr",
      "audio/opus",
      ...DOCUMENT_MIME_TYPES,
    ]),
  },
};

export function isStorageBucket(value: string): value is StorageBucket {
  return (STORAGE_BUCKETS as readonly string[]).includes(value);
}

export function normalizeContentType(mimeType: string | null | undefined): string {
  if (!mimeType) return "";
  return mimeType.split(";")[0].trim().toLowerCase();
}

export function validateBucketUpload(
  bucket: StorageBucket,
  mimeType: string,
  byteLength: number,
): { ok: true; normalizedMime: string } | { ok: false; error: string; status: number } {
  const policy = BUCKET_POLICIES[bucket];
  if (byteLength <= 0) {
    return { ok: false, error: "File is empty", status: 400 };
  }
  if (byteLength > policy.maxBytes) {
    return {
      ok: false,
      error: `File size exceeds ${Math.round(policy.maxBytes / (1024 * 1024))} MB limit for ${bucket}`,
      status: 413,
    };
  }
  const normalizedMime = normalizeContentType(mimeType);
  if (!policy.allowedMimeTypes.has(normalizedMime)) {
    return {
      ok: false,
      error: `Unsupported file type "${normalizedMime || "unknown"}" for ${bucket}`,
      status: 415,
    };
  }
  return { ok: true, normalizedMime };
}

export function buildR2Key(bucket: StorageBucket, relativePath: string): string {
  const clean = relativePath.replace(/^\/+/, "");
  return `${bucket}/${clean}`;
}

export function getPublicObjectUrl(
  bucket: StorageBucket,
  relativePath: string,
): string {
  const clean = relativePath.replace(/^\/+/, "");
  const r2Base = getR2PublicUrl();
  if (r2Base) {
    return `${r2Base}/${bucket}/${clean}`;
  }
  return `${getPublicSiteUrl()}/api/media/${bucket}/${clean}`;
}

export function isAuthorizedPathForBucket(
  bucket: StorageBucket,
  relativePath: string,
  ctx: { userId: string; accountId: string },
): boolean {
  const clean = relativePath.replace(/^\/+/, "");
  if (!clean || clean.includes("..")) return false;
  if (bucket === "avatars") {
    return clean.startsWith(`${ctx.userId}/`);
  }
  return clean.startsWith(`account-${ctx.accountId}/`);
}

export async function putR2Object(args: {
  bucket: StorageBucket;
  relativePath: string;
  body: ArrayBuffer | Uint8Array;
  contentType: string;
  cacheControl?: string;
}): Promise<{ publicUrl: string; path: string }> {
  const r2 = getMediaBucket();
  if (!r2) {
    throw new Error("MEDIA_BUCKET R2 binding is not configured");
  }
  const key = buildR2Key(args.bucket, args.relativePath);
  await r2.put(key, args.body, {
    httpMetadata: {
      contentType: args.contentType,
      cacheControl: args.cacheControl ?? "public, max-age=3600",
    },
  });
  return {
    publicUrl: getPublicObjectUrl(args.bucket, args.relativePath),
    path: args.relativePath,
  };
}

export async function deleteR2Object(
  bucket: StorageBucket,
  relativePath: string,
): Promise<void> {
  const r2 = getMediaBucket();
  if (!r2) {
    throw new Error("MEDIA_BUCKET R2 binding is not configured");
  }
  await r2.delete(buildR2Key(bucket, relativePath));
}
