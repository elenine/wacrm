import { createFileRoute } from "@tanstack/react-router";
import { and, eq } from "drizzle-orm";
import { pipelines } from "@/db/schema";
import { serializePipeline } from "@/db/serializers";
import { isUuid } from "@/lib/api/v1/pagination";
import { requireRole, toErrorResponse } from "@/lib/auth/account";

export const Route = createFileRoute("/api/pipelines/$id/")({
  server: {
    handlers: {
      PATCH: async ({ request, params }) => {
        try {
          const ctx = await requireRole(request, "admin");
          if (!isUuid(params.id)) {
            return Response.json(
              { error: "Invalid pipeline id" },
              { status: 400 },
            );
          }

          const body = (await request.json().catch(() => null)) as {
            name?: unknown;
          } | null;
          const name =
            typeof body?.name === "string" ? body.name.trim() : "";
          if (!name) {
            return Response.json(
              { error: "Pipeline name is required" },
              { status: 400 },
            );
          }

          const [updated] = await ctx.db
            .update(pipelines)
            .set({ name })
            .where(
              and(
                eq(pipelines.id, params.id),
                eq(pipelines.accountId, ctx.accountId),
              ),
            )
            .returning();

          if (!updated) {
            return Response.json(
              { error: "Pipeline not found" },
              { status: 404 },
            );
          }

          return Response.json({ pipeline: serializePipeline(updated) });
        } catch (err) {
          return toErrorResponse(err);
        }
      },

      DELETE: async ({ request, params }) => {
        try {
          const ctx = await requireRole(request, "admin");
          if (!isUuid(params.id)) {
            return Response.json(
              { error: "Invalid pipeline id" },
              { status: 400 },
            );
          }

          const deleted = await ctx.db
            .delete(pipelines)
            .where(
              and(
                eq(pipelines.id, params.id),
                eq(pipelines.accountId, ctx.accountId),
              ),
            )
            .returning({ id: pipelines.id });

          if (deleted.length === 0) {
            return Response.json(
              { error: "Pipeline not found" },
              { status: 404 },
            );
          }

          return Response.json({ ok: true });
        } catch (err) {
          return toErrorResponse(err);
        }
      },
    },
  },
});
