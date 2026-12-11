import { and, eq } from "drizzle-orm";
import { createFileRoute } from "@tanstack/react-router";
import { conversations } from "@/db/schema";
import {
  assignConversation,
  serializeConversationRealtime,
} from "@/db/services/conversations";
import { requireRole, toErrorResponse } from "@/lib/auth/account";
import {
  checkRateLimit,
  rateLimitResponse,
  RATE_LIMITS,
} from "@/lib/rate-limit";
import { publishRealtimeEvent } from "@/lib/realtime/publish";
import { getT } from "@/lib/i18n/translate";
import { isUuid } from "@/lib/api/v1/pagination";

const t = getT("Api");

export const Route = createFileRoute("/api/ai/autoreply/$conversationId")({
  server: {
    handlers: {
      POST: async ({ request, params }) => {
        try {
          const { db, accountId, userId } = await requireRole(request, "agent");

          const limit = checkRateLimit(
            `ai-takeover:${userId}`,
            RATE_LIMITS.send,
          );
          if (!limit.success) return rateLimitResponse(limit);

          const { conversationId } = params;
          if (!isUuid(conversationId)) {
            return Response.json(
              { error: t("common.conversationNotFound") },
              { status: 404 },
            );
          }

          const body = (await request.json().catch(() => null)) as Record<
            string,
            unknown
          > | null;
          if (!body || typeof body.paused !== "boolean") {
            return Response.json(
              { error: t("ai.pausedRequired") },
              { status: 400 },
            );
          }
          const paused = body.paused;
          const assignToMe = body.assign_to_me === true;

          const [conv] = await db
            .select({ id: conversations.id })
            .from(conversations)
            .where(
              and(
                eq(conversations.id, conversationId),
                eq(conversations.accountId, accountId),
              ),
            )
            .limit(1);

          if (!conv) {
            return Response.json(
              { error: t("common.conversationNotFound") },
              { status: 404 },
            );
          }

          if (paused) {
            const [updated] = await db
              .update(conversations)
              .set({ aiAutoreplyDisabled: true, updatedAt: new Date() })
              .where(
                and(
                  eq(conversations.id, conversationId),
                  eq(conversations.accountId, accountId),
                ),
              )
              .returning();

            if (updated) {
              publishRealtimeEvent(accountId, {
                table: "conversations",
                eventType: "UPDATE",
                new: serializeConversationRealtime(updated),
                old: { id: updated.id },
              });
            }

            if (assignToMe) {
              await assignConversation(db, {
                accountId,
                conversationId,
                assigneeUserId: userId,
                actorUserId: userId,
              });
            }
          } else {
            const [updated] = await db
              .update(conversations)
              .set({
                aiAutoreplyDisabled: false,
                assignedAgentId: null,
                aiReplyCount: 0,
                aiHandoffSummary: null,
                updatedAt: new Date(),
              })
              .where(
                and(
                  eq(conversations.id, conversationId),
                  eq(conversations.accountId, accountId),
                ),
              )
              .returning();

            if (updated) {
              publishRealtimeEvent(accountId, {
                table: "conversations",
                eventType: "UPDATE",
                new: serializeConversationRealtime(updated),
                old: { id: updated.id },
              });
            }
          }

          return Response.json({ success: true, paused });
        } catch (err) {
          return toErrorResponse(err);
        }
      },
    },
  },
});
