import { createFileRoute } from "@tanstack/react-router";
import { and, eq } from "drizzle-orm";
import { contacts, conversations } from "@/db/schema";
import { serializeContact, serializeConversation } from "@/db/serializers";
import { fetchContactTagsMap } from "@/db/services/contacts";
import {
  assignConversation,
  serializeConversationRealtime,
} from "@/db/services/conversations";
import { isUuid } from "@/lib/api/v1/pagination";
import { getCurrentAccount, requireRole, toErrorResponse } from "@/lib/auth/account";
import { requireConversationAccess } from "@/lib/auth/number-access";
import { userHasNumberRole } from "@/db/services/number-access";
import { DbServiceError } from "@/db/services/errors";
import { getT } from "@/lib/i18n/translate";
import { publishRealtimeEvent } from "@/lib/realtime/publish";

const VALID_STATUSES = new Set(["open", "pending", "closed"]);
const tNumbers = getT("LibErrors.numbers");

export const Route = createFileRoute("/api/conversations/$id/")({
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

          const [row] = await ctx.db
            .select({
              conversation: conversations,
              contact: contacts,
            })
            .from(conversations)
            .innerJoin(
              contacts,
              and(
                eq(conversations.contactId, contacts.id),
                eq(contacts.accountId, ctx.accountId),
              ),
            )
            .where(
              and(
                eq(conversations.id, params.id),
                eq(conversations.accountId, ctx.accountId),
              ),
            )
            .limit(1);

          if (!row) {
            return Response.json(
              { error: "Conversation not found" },
              { status: 404 },
            );
          }

          const tagsMap = await fetchContactTagsMap(ctx.db, ctx.accountId, [
            row.contact.id,
          ]);

          return Response.json({
            conversation: {
              ...serializeConversation(row.conversation),
              contact: {
                ...serializeContact(row.contact),
                tags: tagsMap.get(row.contact.id) ?? [],
              },
            },
          });
        } catch (err) {
          return toErrorResponse(err);
        }
      },

      PATCH: async ({ request, params }) => {
        try {
          const ctx = await requireRole(request, "agent");
          if (!isUuid(params.id)) {
            return Response.json(
              { error: "Invalid conversation id" },
              { status: 400 },
            );
          }

          const body = (await request.json().catch(() => null)) as Record<
            string,
            unknown
          > | null;
          if (!body || typeof body !== "object" || Array.isArray(body)) {
            return Response.json(
              { error: "Invalid JSON body" },
              { status: 400 },
            );
          }

          // Acting on a thread needs "agent" on the number it belongs to.
          await requireConversationAccess(ctx, params.id, "agent");

          const [existing] = await ctx.db
            .select()
            .from(conversations)
            .where(
              and(
                eq(conversations.id, params.id),
                eq(conversations.accountId, ctx.accountId),
              ),
            )
            .limit(1);

          if (!existing) {
            return Response.json(
              { error: "Conversation not found" },
              { status: 404 },
            );
          }

          let parsedStatus: "open" | "pending" | "closed" | undefined;
          if ("status" in body) {
            if (
              typeof body.status !== "string" ||
              !VALID_STATUSES.has(body.status)
            ) {
              return Response.json(
                { error: "Invalid status; must be open, pending, or closed" },
                { status: 400 },
              );
            }
            parsedStatus = body.status as "open" | "pending" | "closed";
          }

          const hasAssignee = "assigned_agent_id" in body;
          let parsedAssignee: string | null = null;
          if (hasAssignee) {
            if (body.assigned_agent_id === null) {
              parsedAssignee = null;
            } else if (
              typeof body.assigned_agent_id === "string" &&
              isUuid(body.assigned_agent_id.trim())
            ) {
              parsedAssignee = body.assigned_agent_id.trim();
            } else {
              return Response.json(
                { error: "assigned_agent_id must be a UUID or null" },
                { status: 400 },
              );
            }
          }

          // The new assignee must be able to work on this number.
          if (hasAssignee && parsedAssignee) {
            const ok = await userHasNumberRole(
              ctx.db,
              ctx.accountId,
              parsedAssignee,
              existing.whatsappConfigId,
              "agent",
            );
            if (!ok) {
              throw new DbServiceError(
                400,
                "assignee_no_access",
                tNumbers("assigneeNoAccess"),
              );
            }
          }

          const extraPatch: Partial<typeof conversations.$inferInsert> = {};
          let hasExtraFields = false;

          if ("ai_autoreply_disabled" in body) {
            if (typeof body.ai_autoreply_disabled !== "boolean") {
              return Response.json(
                { error: "ai_autoreply_disabled must be a boolean" },
                { status: 400 },
              );
            }
            extraPatch.aiAutoreplyDisabled = body.ai_autoreply_disabled;
            hasExtraFields = true;
          }

          if ("ai_handoff_summary" in body) {
            if (
              body.ai_handoff_summary !== null &&
              typeof body.ai_handoff_summary !== "string"
            ) {
              return Response.json(
                { error: "ai_handoff_summary must be a string or null" },
                { status: 400 },
              );
            }
            extraPatch.aiHandoffSummary = body.ai_handoff_summary;
            hasExtraFields = true;
          }

          if ("unread_count" in body) {
            if (
              typeof body.unread_count !== "number" ||
              !Number.isInteger(body.unread_count) ||
              body.unread_count < 0
            ) {
              return Response.json(
                { error: "unread_count must be a non-negative integer" },
                { status: 400 },
              );
            }
            extraPatch.unreadCount = body.unread_count;
            hasExtraFields = true;
          }

          if (parsedStatus) {
            if (parsedStatus === "closed" && existing.status !== "closed") {
              extraPatch.closedAt = new Date();
              hasExtraFields = true;
            } else if (
              parsedStatus !== "closed" &&
              existing.status === "closed"
            ) {
              extraPatch.closedAt = null;
              hasExtraFields = true;
            }
            if (!hasAssignee) {
              extraPatch.status = parsedStatus;
              hasExtraFields = true;
            }
          }

          if (!hasAssignee && !hasExtraFields) {
            return Response.json({
              conversation: serializeConversation(existing),
            });
          }

          let latest = existing;

          if (hasAssignee) {
            const assigned = await assignConversation(ctx.db, {
              accountId: ctx.accountId,
              conversationId: params.id,
              assigneeUserId: parsedAssignee,
              actorUserId: ctx.userId,
              status: parsedStatus,
            });
            if (!assigned) {
              return Response.json(
                { error: "Conversation not found" },
                { status: 404 },
              );
            }
            latest = assigned;
          }

          if (hasExtraFields) {
            const [updated] = await ctx.db
              .update(conversations)
              .set({
                ...extraPatch,
                updatedAt: new Date(),
              })
              .where(
                and(
                  eq(conversations.id, params.id),
                  eq(conversations.accountId, ctx.accountId),
                ),
              )
              .returning();
            if (updated) {
              latest = updated;
              publishRealtimeEvent(ctx.accountId, {
                table: "conversations",
                eventType: "UPDATE",
                new: serializeConversationRealtime(updated),
                old: { id: existing.id, status: existing.status },
              });
            }
          }

          return Response.json({
            conversation: serializeConversation(latest),
          });
        } catch (err) {
          return toErrorResponse(err);
        }
      },
    },
  },
});
