import { desc, eq } from "drizzle-orm";
import { createFileRoute } from "@tanstack/react-router";
import { webhookEndpoints } from "@/db/schema";
import { fail, ok, okList, toApiErrorResponse } from "@/lib/api/v1/respond";
import { requireApiKey } from "@/lib/auth/api-context";
import {
  checkWebhookUrl,
  generateWebhookSecret,
  type ApiWebhookEndpoint,
} from "@/lib/webhooks/endpoints";
import { normalizeEvents } from "@/lib/webhooks/events";
import { encrypt } from "@/lib/whatsapp/encryption";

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

export const Route = createFileRoute("/api/v1/webhooks/")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        try {
          const ctx = await requireApiKey(request, "webhooks:manage");

          const rows = await ctx.db
            .select()
            .from(webhookEndpoints)
            .where(eq(webhookEndpoints.accountId, ctx.accountId))
            .orderBy(desc(webhookEndpoints.createdAt));

          return okList(rows.map(toPublicWebhook), null);
        } catch (err) {
          return toApiErrorResponse(err);
        }
      },

      POST: async ({ request }) => {
        try {
          const ctx = await requireApiKey(request, "webhooks:manage");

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

          const urlCheck = checkWebhookUrl(body.url);
          if (!urlCheck.ok) {
            return fail("bad_request", urlCheck.message, 400);
          }

          const events = normalizeEvents(body.events);
          if (!events) {
            return fail(
              "bad_request",
              "'events' must be a non-empty array of known event names",
              400,
            );
          }

          const secret = generateWebhookSecret();

          const [created] = await ctx.db
            .insert(webhookEndpoints)
            .values({
              accountId: ctx.accountId,
              createdBy: ctx.createdBy,
              url: urlCheck.url,
              secret: encrypt(secret),
              events,
            })
            .returning();

          if (!created) {
            return fail("internal", "Failed to create webhook", 500);
          }

          return ok({ ...toPublicWebhook(created), secret }, 201);
        } catch (err) {
          return toApiErrorResponse(err);
        }
      },
    },
  },
});
