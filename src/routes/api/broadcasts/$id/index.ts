import { createFileRoute } from "@tanstack/react-router";
import { and, asc, desc, eq } from "drizzle-orm";
import { broadcastRecipients, broadcasts, contacts } from "@/db/schema";
import {
  serializeBroadcast,
  serializeBroadcastRecipient,
  serializeContact,
} from "@/db/serializers";
import { broadcastDeliveryInFlight } from "@/db/services/broadcasts";
import { isUuid } from "@/lib/api/v1/pagination";
import { getCurrentAccount, requireRole, toErrorResponse } from "@/lib/auth/account";
import { requireBroadcastAccess } from "@/lib/auth/number-access";

const ALLOWED_STATUSES = new Set([
  "draft",
  "scheduled",
  "sending",
  "sent",
  "failed",
]);

export const Route = createFileRoute("/api/broadcasts/$id/")({
  server: {
    handlers: {
      GET: async ({ request, params }) => {
        try {
          const ctx = await getCurrentAccount(request);
          await requireBroadcastAccess(ctx, params.id, "viewer");
          if (!isUuid(params.id)) {
            return Response.json({ error: "Invalid broadcast id" }, { status: 400 });
          }

          const [row] = await ctx.db
            .select()
            .from(broadcasts)
            .where(
              and(
                eq(broadcasts.id, params.id),
                eq(broadcasts.accountId, ctx.accountId),
              ),
            )
            .limit(1);

          if (!row) {
            return Response.json({ error: "Broadcast not found" }, { status: 404 });
          }

          const [inFlight, recipientRows] = await Promise.all([
            broadcastDeliveryInFlight(ctx.db, ctx.accountId, params.id),
            ctx.db
              .select({
                recipient: broadcastRecipients,
                contact: contacts,
              })
              .from(broadcastRecipients)
              .leftJoin(contacts, eq(broadcastRecipients.contactId, contacts.id))
              .where(eq(broadcastRecipients.broadcastId, params.id))
              .orderBy(
                desc(broadcastRecipients.createdAt),
                asc(broadcastRecipients.id),
              ),
          ]);

          return Response.json({
            broadcast: serializeBroadcast(row),
            delivery_in_flight: inFlight,
            recipients: recipientRows.map((entry) => ({
              ...serializeBroadcastRecipient(entry.recipient),
              contact: entry.contact ? serializeContact(entry.contact) : undefined,
            })),
          });
        } catch (err) {
          return toErrorResponse(err);
        }
      },

      PATCH: async ({ request, params }) => {
        try {
          const ctx = await requireRole(request, "agent");
          await requireBroadcastAccess(ctx, params.id, "agent");
          if (!isUuid(params.id)) {
            return Response.json({ error: "Invalid broadcast id" }, { status: 400 });
          }

          const body = (await request.json().catch(() => null)) as Record<
            string,
            unknown
          > | null;
          if (!body || typeof body !== "object") {
            return Response.json({ error: "Invalid request body" }, { status: 400 });
          }

          const patch: Partial<typeof broadcasts.$inferInsert> = {};
          if (typeof body.status === "string" && ALLOWED_STATUSES.has(body.status)) {
            patch.status = body.status;
          }
          if (
            typeof body.total_recipients === "number" &&
            Number.isFinite(body.total_recipients)
          ) {
            patch.totalRecipients = Math.max(0, Math.floor(body.total_recipients));
          }
          if (body.delivery_lease_until === null) {
            patch.deliveryLeaseUntil = null;
          }

          const [updated] = await ctx.db
            .update(broadcasts)
            .set(patch)
            .where(
              and(
                eq(broadcasts.id, params.id),
                eq(broadcasts.accountId, ctx.accountId),
              ),
            )
            .returning();

          if (!updated) {
            return Response.json({ error: "Broadcast not found" }, { status: 404 });
          }

          return Response.json({ broadcast: serializeBroadcast(updated) });
        } catch (err) {
          return toErrorResponse(err);
        }
      },

      DELETE: async ({ request, params }) => {
        try {
          const ctx = await requireRole(request, "agent");
          await requireBroadcastAccess(ctx, params.id, "agent");
          if (!isUuid(params.id)) {
            return Response.json({ error: "Invalid broadcast id" }, { status: 400 });
          }

          const deleted = await ctx.db
            .delete(broadcasts)
            .where(
              and(
                eq(broadcasts.id, params.id),
                eq(broadcasts.accountId, ctx.accountId),
              ),
            )
            .returning({ id: broadcasts.id });

          if (deleted.length === 0) {
            return Response.json({ error: "Broadcast not found" }, { status: 404 });
          }

          return Response.json({ success: true });
        } catch (err) {
          return toErrorResponse(err);
        }
      },
    },
  },
});
