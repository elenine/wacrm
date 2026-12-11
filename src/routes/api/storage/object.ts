import { createFileRoute } from "@tanstack/react-router";
import {
  getCurrentAccount,
  requireRole,
  toErrorResponse,
} from "@/lib/auth/account";
import {
  deleteR2Object,
  isAuthorizedPathForBucket,
  isStorageBucket,
} from "@/lib/storage/r2";

export const Route = createFileRoute("/api/storage/object")({
  server: {
    handlers: {
      DELETE: async ({ request }) => {
        try {
          const body = (await request.json().catch(() => null)) as {
            bucket?: unknown;
            path?: unknown;
          } | null;

          const bucket = body?.bucket;
          const path = body?.path;

          if (typeof bucket !== "string" || !isStorageBucket(bucket)) {
            return Response.json(
              { error: "Invalid storage bucket" },
              { status: 400 },
            );
          }
          if (typeof path !== "string" || path.trim().length === 0) {
            return Response.json(
              { error: "Object path is required" },
              { status: 400 },
            );
          }

          const ctx =
            bucket === "avatars"
              ? await getCurrentAccount(request)
              : await requireRole(request, "agent");

          if (!isAuthorizedPathForBucket(bucket, path, ctx)) {
            return Response.json({ error: "Forbidden" }, { status: 403 });
          }

          await deleteR2Object(bucket, path);
          return Response.json({ success: true });
        } catch (err) {
          return toErrorResponse(err);
        }
      },
    },
  },
});
