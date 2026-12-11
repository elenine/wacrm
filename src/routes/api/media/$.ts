import { createFileRoute } from "@tanstack/react-router";
import { getMediaBucket } from "@/lib/env";
import { normalizeContentType } from "@/lib/storage/r2";

function isSafeInlineMedia(contentType: string): boolean {
  const mime = normalizeContentType(contentType);
  if (!mime) return false;
  if (mime === "image/svg+xml") return false;
  return (
    mime.startsWith("image/") ||
    mime.startsWith("video/") ||
    mime.startsWith("audio/")
  );
}

export const Route = createFileRoute("/api/media/$")({
  server: {
    handlers: {
      GET: async ({ params }) => {
        const key = (params._splat ?? "").replace(/^\/+/, "");
        if (!key || key.includes("..")) {
          return new Response("Not found", { status: 404 });
        }

        const bucket = getMediaBucket();
        if (!bucket) {
          return Response.json(
            { error: "Media storage is not configured" },
            { status: 503 },
          );
        }

        const object = await bucket.get(key);
        if (!object) {
          return new Response("Not found", { status: 404 });
        }

        const contentType =
          object.httpMetadata?.contentType || "application/octet-stream";
        const disposition = isSafeInlineMedia(contentType)
          ? "inline"
          : "attachment";

        const headers = new Headers();
        headers.set("Content-Type", contentType);
        headers.set("X-Content-Type-Options", "nosniff");
        headers.set("Cache-Control", "public, max-age=31536000, immutable");
        headers.set("Content-Disposition", disposition);
        if (object.httpEtag) {
          headers.set("ETag", object.httpEtag);
        }

        return new Response(object.body, {
          status: 200,
          headers,
        });
      },
    },
  },
});
