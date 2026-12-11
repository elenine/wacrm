import { and, eq } from "drizzle-orm";
import { createFileRoute } from "@tanstack/react-router";
import { broadcasts } from "@/db/schema";
import { isUuid } from "@/lib/api/v1/pagination";
import { fail, ok, toApiErrorResponse } from "@/lib/api/v1/respond";
import { requireApiKey } from "@/lib/auth/api-context";

export const Route = createFileRoute("/api/v1/broadcasts/$id")({
  server: {
    handlers: {
      GET: async ({ request, params }) => {
        try {
          const ctx = await requireApiKey(request, "broadcasts:send");
          const { id } = params;
          if (!isUuid(id)) {
            return fail("not_found", "Broadcast not found", 404);
          }

          const [data] = await ctx.db
            .select({
              id: broadcasts.id,
              name: broadcasts.name,
              templateName: broadcasts.templateName,
              templateLanguage: broadcasts.templateLanguage,
              status: broadcasts.status,
              totalRecipients: broadcasts.totalRecipients,
              sentCount: broadcasts.sentCount,
              deliveredCount: broadcasts.deliveredCount,
              readCount: broadcasts.readCount,
              repliedCount: broadcasts.repliedCount,
              failedCount: broadcasts.failedCount,
              createdAt: broadcasts.createdAt,
              updatedAt: broadcasts.updatedAt,
            })
            .from(broadcasts)
            .where(
              and(eq(broadcasts.id, id), eq(broadcasts.accountId, ctx.accountId)),
            )
            .limit(1);

          if (!data) {
            return fail("not_found", "Broadcast not found", 404);
          }

          return ok({
            id: data.id,
            name: data.name,
            template_name: data.templateName,
            template_language: data.templateLanguage,
            status: data.status,
            total_recipients: data.totalRecipients ?? 0,
            sent_count: data.sentCount ?? 0,
            delivered_count: data.deliveredCount ?? 0,
            read_count: data.readCount ?? 0,
            replied_count: data.repliedCount ?? 0,
            failed_count: data.failedCount ?? 0,
            created_at:
              data.createdAt?.toISOString() ?? new Date(0).toISOString(),
            updated_at:
              data.updatedAt?.toISOString() ?? new Date(0).toISOString(),
          });
        } catch (err) {
          return toApiErrorResponse(err);
        }
      },
    },
  },
});
