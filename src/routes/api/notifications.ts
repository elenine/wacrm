import { createFileRoute } from "@tanstack/react-router";
import { and, count, desc, eq, inArray, isNull, or, type SQL } from "drizzle-orm";
import { contacts, conversations, notifications, profiles } from "@/db/schema";
import { serializeNotification } from "@/db/serializers";
import { isUuid } from "@/lib/api/v1/pagination";
import { getCurrentAccount, toErrorResponse } from "@/lib/auth/account";
import {
  configFilterSql,
  loadNumberAccess,
  readRequestedScope,
  resolveScope,
} from "@/lib/auth/number-access";
import { publishRealtimeEvent } from "@/lib/realtime/publish";

const DEFAULT_LIMIT = 100;
const MAX_LIMIT = 200;

export const Route = createFileRoute("/api/notifications")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        try {
          const ctx = await getCurrentAccount(request);
          const url = new URL(request.url);
          const countOnly = url.searchParams.get("countOnly");

          // Only notifications about conversations on numbers in scope
          // (those without a conversation stay visible).
          const access = await loadNumberAccess(ctx);
          const scope = resolveScope(access, readRequestedScope(request));
          const numberFilter = configFilterSql(
            conversations.whatsappConfigId,
            access,
            scope,
          );
          const scopeClause: SQL | undefined = numberFilter
            ? or(
                isNull(notifications.conversationId),
                inArray(
                  notifications.conversationId,
                  ctx.db
                    .select({ id: conversations.id })
                    .from(conversations)
                    .where(
                      and(
                        eq(conversations.accountId, ctx.accountId),
                        numberFilter,
                      ),
                    ),
                ),
              )
            : undefined;

          if (countOnly === "1" || countOnly === "true") {
            const [row] = await ctx.db
              .select({ total: count() })
              .from(notifications)
              .where(
                and(
                  eq(notifications.accountId, ctx.accountId),
                  eq(notifications.userId, ctx.userId),
                  isNull(notifications.readAt),
                  scopeClause,
                ),
              );
            return Response.json({ count: Number(row?.total ?? 0) });
          }

          const rawLimit = Number(url.searchParams.get("limit"));
          const limit =
            Number.isFinite(rawLimit) && rawLimit > 0
              ? Math.min(Math.floor(rawLimit), MAX_LIMIT)
              : DEFAULT_LIMIT;

          const rawOffset = Number(url.searchParams.get("offset"));
          const offset =
            Number.isFinite(rawOffset) && rawOffset >= 0
              ? Math.floor(rawOffset)
              : 0;

          const rows = await ctx.db
            .select()
            .from(notifications)
            .where(
              and(
                eq(notifications.accountId, ctx.accountId),
                eq(notifications.userId, ctx.userId),
                scopeClause,
              ),
            )
            .orderBy(desc(notifications.createdAt))
            .limit(limit)
            .offset(offset);

          const actorIds = [
            ...new Set(
              rows
                .map((r) => r.actorUserId)
                .filter((id): id is string => Boolean(id)),
            ),
          ];
          const contactIds = [
            ...new Set(
              rows
                .map((r) => r.contactId)
                .filter((id): id is string => Boolean(id)),
            ),
          ];

          const [actorRows, contactRows] = await Promise.all([
            actorIds.length > 0
              ? ctx.db
                  .select({
                    userId: profiles.userId,
                    fullName: profiles.fullName,
                  })
                  .from(profiles)
                  .where(
                    and(
                      eq(profiles.accountId, ctx.accountId),
                      inArray(profiles.userId, actorIds),
                    ),
                  )
              : Promise.resolve([]),
            contactIds.length > 0
              ? ctx.db
                  .select({
                    id: contacts.id,
                    name: contacts.name,
                    phone: contacts.phone,
                  })
                  .from(contacts)
                  .where(
                    and(
                      eq(contacts.accountId, ctx.accountId),
                      inArray(contacts.id, contactIds),
                    ),
                  )
              : Promise.resolve([]),
          ]);

          const actorNames = Object.fromEntries(
            actorRows.map((a) => [a.userId, a.fullName?.trim() || ""]),
          );
          const contactNames = Object.fromEntries(
            contactRows.map((c) => [c.id, c.name?.trim() || c.phone || ""]),
          );

          return Response.json({
            notifications: rows.map(serializeNotification),
            actorNames,
            contactNames,
          });
        } catch (err) {
          return toErrorResponse(err);
        }
      },

      PATCH: async ({ request }) => {
        try {
          const ctx = await getCurrentAccount(request);
          const body = (await request.json().catch(() => null)) as {
            ids?: unknown;
            markAll?: unknown;
          } | null;

          if (!body || typeof body !== "object") {
            return Response.json(
              { error: "Invalid JSON body" },
              { status: 400 },
            );
          }

          const now = new Date();
          let updatedRows: (typeof notifications.$inferSelect)[];

          if (body.markAll === true) {
            updatedRows = await ctx.db
              .update(notifications)
              .set({ readAt: now })
              .where(
                and(
                  eq(notifications.accountId, ctx.accountId),
                  eq(notifications.userId, ctx.userId),
                  isNull(notifications.readAt),
                ),
              )
              .returning();
          } else if (Array.isArray(body.ids) && body.ids.length > 0) {
            const ids: string[] = [];
            for (const rawId of body.ids) {
              if (typeof rawId !== "string" || !isUuid(rawId)) {
                return Response.json(
                  { error: "Every id must be a valid UUID" },
                  { status: 400 },
                );
              }
              if (!ids.includes(rawId)) ids.push(rawId);
            }

            updatedRows = await ctx.db
              .update(notifications)
              .set({ readAt: now })
              .where(
                and(
                  eq(notifications.accountId, ctx.accountId),
                  eq(notifications.userId, ctx.userId),
                  inArray(notifications.id, ids),
                  isNull(notifications.readAt),
                ),
              )
              .returning();
          } else {
            return Response.json(
              { error: "Provide ids array or markAll: true" },
              { status: 400 },
            );
          }

          for (const row of updatedRows) {
            publishRealtimeEvent(ctx.accountId, {
              table: "notifications",
              eventType: "UPDATE",
              targetUserId: ctx.userId,
              new: serializeNotification(row),
              old: { id: row.id },
            });
          }

          return Response.json({
            ok: true,
            updated: updatedRows.length,
            read_at: now.toISOString(),
          });
        } catch (err) {
          return toErrorResponse(err);
        }
      },
    },
  },
});
