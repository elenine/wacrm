import { createFileRoute } from "@tanstack/react-router";
import { and, asc, desc, eq, lte, type SQL } from "drizzle-orm";
import { conversations, messageReactions, messages } from "@/db/schema";
import { serializeMessage, serializeReaction } from "@/db/serializers";
import { isUuid } from "@/lib/api/v1/pagination";
import { getCurrentAccount, toErrorResponse } from "@/lib/auth/account";
import { requireConversationAccess } from "@/lib/auth/number-access";

const DEFAULT_LIMIT = 200;
const MAX_LIMIT = 500;

export const Route = createFileRoute("/api/conversations/$id/messages")({
  server: {
    handlers: {
      GET: async ({ request, params }) => {
        try {
          const ctx = await getCurrentAccount(request);
          if (!isUuid(params.id)) {
            return Response.json(
              { error: "Invalid conversation id" },
              { status: 400 },
            );
          }

          await requireConversationAccess(ctx, params.id, "viewer");

          const [conv] = await ctx.db
            .select({ id: conversations.id })
            .from(conversations)
            .where(
              and(
                eq(conversations.id, params.id),
                eq(conversations.accountId, ctx.accountId),
              ),
            )
            .limit(1);

          if (!conv) {
            return Response.json(
              { error: "Conversation not found" },
              { status: 404 },
            );
          }

          const url = new URL(request.url);
          const rawLimit = Number(url.searchParams.get("limit"));
          const limit =
            Number.isFinite(rawLimit) && rawLimit > 0
              ? Math.min(Math.floor(rawLimit), MAX_LIMIT)
              : DEFAULT_LIMIT;

          const beforeParam = url.searchParams.get("before")?.trim();
          const conditions: SQL[] = [eq(messages.conversationId, params.id)];
          if (beforeParam) {
            const parsedDate = new Date(beforeParam);
            if (Number.isNaN(parsedDate.getTime())) {
              return Response.json(
                { error: "Invalid before timestamp" },
                { status: 400 },
              );
            }
            conditions.push(lte(messages.createdAt, parsedDate));
          }

          const [msgRows, reactionRows] = await Promise.all([
            ctx.db
              .select()
              .from(messages)
              .where(and(...conditions))
              .orderBy(desc(messages.createdAt), desc(messages.id))
              .limit(limit),
            ctx.db
              .select()
              .from(messageReactions)
              .where(eq(messageReactions.conversationId, params.id))
              .orderBy(asc(messageReactions.createdAt)),
          ]);

          const hasMore = msgRows.length === limit;

          return Response.json({
            messages: msgRows.slice().reverse().map(serializeMessage),
            reactions: reactionRows.map(serializeReaction),
            has_more: hasMore,
          });
        } catch (err) {
          return toErrorResponse(err);
        }
      },
    },
  },
});
