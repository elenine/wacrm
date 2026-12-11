import { and, desc, eq, lt, or, type SQL } from "drizzle-orm";
import { createFileRoute } from "@tanstack/react-router";
import { conversations, messages } from "@/db/schema";
import { serializeMessage as serializeDbMessage } from "@/db/serializers";
import { serializeMessage } from "@/lib/api/v1/conversations";
import { buildPage, isUuid, parseListParams } from "@/lib/api/v1/pagination";
import { fail, okList, toApiErrorResponse } from "@/lib/api/v1/respond";
import { requireApiKey } from "@/lib/auth/api-context";
import type { Message } from "@/types";

export const Route = createFileRoute("/api/v1/conversations/$id/messages")({
  server: {
    handlers: {
      GET: async ({ request, params }) => {
        try {
          const ctx = await requireApiKey(request, "messages:read");
          const { id } = params;
          if (!isUuid(id)) {
            return fail("not_found", "Conversation not found", 404);
          }

          const { limit, cursor } = parseListParams(request);

          const [conv] = await ctx.db
            .select({ id: conversations.id })
            .from(conversations)
            .where(
              and(
                eq(conversations.id, id),
                eq(conversations.accountId, ctx.accountId),
              ),
            )
            .limit(1);

          if (!conv) {
            return fail("not_found", "Conversation not found", 404);
          }

          const conditions: SQL[] = [eq(messages.conversationId, id)];
          if (cursor) {
            const cursorDate = new Date(cursor.createdAt);
            conditions.push(
              or(
                lt(messages.createdAt, cursorDate),
                and(
                  eq(messages.createdAt, cursorDate),
                  lt(messages.id, cursor.id),
                ),
              )!,
            );
          }

          const rows = await ctx.db
            .select()
            .from(messages)
            .where(and(...conditions))
            .orderBy(desc(messages.createdAt), desc(messages.id))
            .limit(limit + 1);

          const serializedRows = rows.map(
            (r) => serializeDbMessage(r) as unknown as Message,
          );
          const { items, nextCursor } = buildPage(serializedRows, limit);

          return okList(items.map(serializeMessage), nextCursor);
        } catch (err) {
          return toApiErrorResponse(err);
        }
      },
    },
  },
});
