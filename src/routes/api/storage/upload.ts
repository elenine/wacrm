import { createFileRoute } from "@tanstack/react-router";
import {
  getCurrentAccount,
  requireRole,
  toErrorResponse,
} from "@/lib/auth/account";
import {
  isStorageBucket,
  putR2Object,
  validateBucketUpload,
} from "@/lib/storage/r2";
import { buildMediaPath } from "@/lib/storage/upload-media";

const MIME_TO_EXT: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
  "image/gif": "gif",
};

function resolveAvatarExt(fileName: string, mimeType: string): string {
  const fromName = /\.([a-zA-Z0-9]+)$/.exec(fileName)?.[1]?.toLowerCase();
  if (fromName) return fromName;
  return MIME_TO_EXT[mimeType] ?? "png";
}

export const Route = createFileRoute("/api/storage/upload")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        try {
          const formData = await request.formData().catch(() => null);
          if (!formData) {
            return Response.json(
              { error: "Expected multipart/form-data body" },
              { status: 400 },
            );
          }

          const rawBucket = formData.get("bucket");
          if (typeof rawBucket !== "string" || !isStorageBucket(rawBucket)) {
            return Response.json(
              { error: "Invalid storage bucket" },
              { status: 400 },
            );
          }

          const ctx =
            rawBucket === "avatars"
              ? await getCurrentAccount(request)
              : await requireRole(request, "agent");

          const file = formData.get("file");
          if (
            !file ||
            typeof file === "string" ||
            typeof file.arrayBuffer !== "function"
          ) {
            return Response.json(
              { error: "File is required" },
              { status: 400 },
            );
          }

          const buffer = await file.arrayBuffer();
          const validation = validateBucketUpload(
            rawBucket,
            file.type,
            buffer.byteLength,
          );
          if (!validation.ok) {
            return Response.json(
              { error: validation.error },
              { status: validation.status },
            );
          }

          const fileName =
            "name" in file && typeof file.name === "string"
              ? file.name
              : "file";
          const relativePath =
            rawBucket === "avatars"
              ? `${ctx.userId}/avatar-${Date.now()}.${resolveAvatarExt(fileName, validation.normalizedMime)}`
              : buildMediaPath(ctx.accountId, fileName);

          const { publicUrl, path } = await putR2Object({
            bucket: rawBucket,
            relativePath,
            body: buffer,
            contentType: validation.normalizedMime,
          });

          return Response.json({ publicUrl, path });
        } catch (err) {
          return toErrorResponse(err);
        }
      },
    },
  },
});
