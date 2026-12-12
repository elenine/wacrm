import { createFileRoute } from "@tanstack/react-router";
import { and, eq, inArray } from "drizzle-orm";
import { broadcastRecipients, broadcasts, contacts } from "@/db/schema";
import { serializeBroadcastRecipient, serializeContact } from "@/db/serializers";
import { isUuid } from "@/lib/api/v1/pagination";
import { requireRole, toErrorResponse } from "@/lib/auth/account";
import { requireBroadcastAccess } from "@/lib/auth/number-access";

const VALID_RECIPIENT_STATUSES = new Set([
  "pending",
  "sent",
  "delivered",
  "read",
  "replied",
  "failed",
]);

export const Route = createFileRoute("/api/broadcasts/$id/recipients")({
  server: {
    handlers: {
      POST: async ({ request, params }) => {
        try {
          const ctx = await requireRole(request, "agent");
          await requireBroadcastAccess(ctx, params.id, "agent");
          if (!isUuid(params.id)) {
            return Response.json({ error: "Invalid broadcast id" }, { status: 400 });
          }

          const [owned] = await ctx.db
            .select({ id: broadcasts.id })
            .from(broadcasts)
            .where(
              and(
                eq(broadcasts.id, params.id),
                eq(broadcasts.accountId, ctx.accountId),
              ),
            )
            .limit(1);
          if (!owned) {
            return Response.json({ error: "Broadcast not found" }, { status: 404 });
          }

          const body = (await request.json().catch(() => null)) as {
            recipients?: Array<{
              contact_id: string;
              template_params?: unknown;
              status?: string;
            }>;
          } | null;

          const items = Array.isArray(body?.recipients) ? body.recipients : [];
          if (items.length === 0) {
            return Response.json({ recipients: [] });
          }

          const requestedContactIds = [
            ...new Set(
              items
                .map((item) => item.contact_id)
                .filter((id): id is string => typeof id === "string" && isUuid(id)),
            ),
          ];
          if (requestedContactIds.length === 0) {
            return Response.json({ recipients: [] });
          }

          // Verify only the requested contact IDs belong to this account.
          const accountContacts = await ctx.db
            .select()
            .from(contacts)
            .where(
              and(
                eq(contacts.accountId, ctx.accountId),
                inArray(contacts.id, requestedContactIds),
              ),
            );
          const contactMap = new Map(accountContacts.map((c) => [c.id, c]));

          const values: (typeof broadcastRecipients.$inferInsert)[] = [];
          for (const item of items) {
            if (!isUuid(item.contact_id) || !contactMap.has(item.contact_id)) {
              continue;
            }
            values.push({
              broadcastId: params.id,
              contactId: item.contact_id,
              status:
                item.status && VALID_RECIPIENT_STATUSES.has(item.status)
                  ? item.status
                  : "pending",
              templateParams: item.template_params ?? null,
            });
          }

          if (values.length === 0) {
            return Response.json({ recipients: [] });
          }

          const inserted = await ctx.db
            .insert(broadcastRecipients)
            .values(values)
            .returning();

          return Response.json(
            {
              recipients: inserted.map((r) => ({
                ...serializeBroadcastRecipient(r),
                contact: r.contactId
                  ? (() => {
                      const c = contactMap.get(r.contactId);
                      return c ? serializeContact(c) : undefined;
                    })()
                  : undefined,
              })),
            },
            { status: 201 },
          );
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

          const [owned] = await ctx.db
            .select({ id: broadcasts.id })
            .from(broadcasts)
            .where(
              and(
                eq(broadcasts.id, params.id),
                eq(broadcasts.accountId, ctx.accountId),
              ),
            )
            .limit(1);
          if (!owned) {
            return Response.json({ error: "Broadcast not found" }, { status: 404 });
          }

          const body = (await request.json().catch(() => null)) as {
            updates?: Array<{
              id: string;
              status?: string;
              sent_at?: string | null;
              whatsapp_message_id?: string | null;
              error_message?: string | null;
            }>;
          } | null;

          const updates = Array.isArray(body?.updates) ? body.updates : [];
          for (const upd of updates) {
            if (!isUuid(upd.id)) continue;
            const patch: Partial<typeof broadcastRecipients.$inferInsert> = {};
            if (upd.status && VALID_RECIPIENT_STATUSES.has(upd.status)) {
              patch.status = upd.status;
            }
            if (typeof upd.sent_at === "string") {
              const dt = new Date(upd.sent_at);
              if (!Number.isNaN(dt.getTime())) patch.sentAt = dt;
            }
            if (upd.whatsapp_message_id !== undefined) {
              patch.whatsappMessageId = upd.whatsapp_message_id;
            }
            if (upd.error_message !== undefined) {
              patch.errorMessage = upd.error_message;
            }
            if (Object.keys(patch).length > 0) {
              await ctx.db
                .update(broadcastRecipients)
                .set(patch)
                .where(
                  and(
                    eq(broadcastRecipients.id, upd.id),
                    eq(broadcastRecipients.broadcastId, params.id),
                  ),
                );
            }
          }

          return Response.json({ success: true });
        } catch (err) {
          return toErrorResponse(err);
        }
      },
    },
  },
});
