import { and, eq } from "drizzle-orm";
import { createFileRoute } from "@tanstack/react-router";
import { webhookEndpoints } from "@/db/schema";
import { isUuid } from "@/lib/api/v1/pagination";
import { fail, ok, toApiErrorResponse } from "@/lib/api/v1/respond";
import { requireApiKey } from "@/lib/auth/api-context";
import {
  checkWebhookUrl,
  type ApiWebhookEndpoint,
} from "@/lib/webhooks/endpoints";
import { normalizeEvents } from "@/lib/webhooks/events";

function toPublicWebhook(
  row: typeof webhookEndpoints.$inferSelect,
): ApiWebhookEndpoint {
  return {
    id: row.id,
    url: row.url,
    events: row.events ?? [],
    is_active: row.isActive,
    last_delivery_at: row.lastDeliveryAt?.toISOString() ?? null,
    failure_count: row.failureCount,
    created_at: row.createdAt.toISOString(),
  };
}

export const Route = createFileRoute("/api/v1/webhooks/$id")({
  server: {
    handlers: {
      GET: async ({ request, params }) => {
        try {
          const ctx = await requireApiKey(request, "webhooks:manage");
          const { id } = params;
          if (!isUuid(id)) {
            return fail("not_found", "Webhook not found", 404);
          }

          const [data] = await ctx.db
            .select()
            .from(webhookEndpoints)
            .where(
              and(
                eq(webhookEndpoints.id, id),
                eq(webhookEndpoints.accountId, ctx.accountId),
              ),
            )
            .limit(1);

          if (!data) return fail("not_found", "Webhook not found", 404);
          return ok(toPublicWebhook(data));
        } catch (err) {
          return toApiErrorResponse(err);
        }
      },

      PATCH: async ({ request, params }) => {
        try {
          const ctx = await requireApiKey(request, "webhooks:manage");
          const { id } = params;
          if (!isUuid(id)) {
            return fail("not_found", "Webhook not found", 404);
          }

          const body = (await request.json().catch(() => null)) as Record<
            string,
            unknown
          > | null;
          if (!body || typeof body !== "object") {
            return fail(
              "bad_request",
              "Request body must be a JSON object",
              400,
            );
          }

          const updates: Partial<typeof webhookEndpoints.$inferInsert> = {};

          if ("url" in body) {
            const urlCheck = checkWebhookUrl(body.url);
            if (!urlCheck.ok) {
              return fail("bad_request", urlCheck.message, 400);
            }
            updates.url = urlCheck.url;
          }

          if ("events" in body) {
            const events = normalizeEvents(body.events);
            if (!events) {
              return fail(
                "bad_request",
                "'events' must be a non-empty array of known event names",
                400,
              );
            }
            updates.events = events;
          }

          if ("is_active" in body) {
            if (typeof body.is_active !== "boolean") {
              return fail("bad_request", "'is_active' must be a boolean", 400);
            }
            updates.isActive = body.is_active;
            if (body.is_active === true) updates.failureCount = 0;
          }

          if (Object.keys(updates).length === 0) {
            return fail("bad_request", "No updatable fields provided", 400);
          }

          const [data] = await ctx.db
            .update(webhookEndpoints)
            .set(updates)
            .where(
              and(
                eq(webhookEndpoints.id, id),
                eq(webhookEndpoints.accountId, ctx.accountId),
              ),
            )
            .returning();

          if (!data) return fail("not_found", "Webhook not found", 404);
          return ok(toPublicWebhook(data));
        } catch (err) {
          return toApiErrorResponse(err);
        }
      },

      DELETE: async ({ request, params }) => {
        try {
          const ctx = await requireApiKey(request, "webhooks:manage");
          const { id } = params;
          if (!isUuid(id)) {
            return fail("not_found", "Webhook not found", 404);
          }

          const [deleted] = await ctx.db
            .delete(webhookEndpoints)
            .where(
              and(
                eq(webhookEndpoints.id, id),
                eq(webhookEndpoints.accountId, ctx.accountId),
              ),
            )
            .returning({ id: webhookEndpoints.id });

          if (!deleted) return fail("not_found", "Webhook not found", 404);
          return ok({ id: deleted.id, deleted: true });
        } catch (err) {
          return toApiErrorResponse(err);
        }
      },
    },
  },
});
