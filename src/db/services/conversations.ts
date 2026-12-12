import { and, eq, sql } from "drizzle-orm";
import type { Db } from "@/db";
import { contacts, conversations, notifications, profiles } from "@/db/schema";
import { userHasNumberRole } from "@/db/services/number-access";
import { publishRealtimeEvent } from "@/lib/realtime/publish";

/**
 * Assign (or unassign) a conversation and create + broadcast the assignment
 * notification when assigned to another member of the same account.
 *
 * Replaces the old Supabase `notify_conversation_assigned()` trigger (which
 * relied on `auth.uid()`, unavailable on Neon).
 */
export async function assignConversation(
  db: Db,
  args: {
    accountId: string;
    conversationId: string;
    assigneeUserId: string | null;
    actorUserId?: string | null;
    status?: "open" | "pending" | "closed";
  },
): Promise<typeof conversations.$inferSelect | null> {
  const [existing] = await db
    .select()
    .from(conversations)
    .where(
      and(
        eq(conversations.id, args.conversationId),
        eq(conversations.accountId, args.accountId),
      ),
    )
    .limit(1);

  if (!existing) return null;

  let validAssigneeId: string | null = args.assigneeUserId;
  if (validAssigneeId) {
    const [member] = await db
      .select({ userId: profiles.userId })
      .from(profiles)
      .where(
        and(
          eq(profiles.userId, validAssigneeId),
          eq(profiles.accountId, args.accountId),
        ),
      )
      .limit(1);
    if (!member) {
      validAssigneeId = null;
    } else if (
      !(await userHasNumberRole(
        db,
        args.accountId,
        validAssigneeId,
        existing.whatsappConfigId,
        "agent",
      ))
    ) {
      validAssigneeId = null;
    }
  }

  const updateSet: Partial<typeof conversations.$inferInsert> = {
    assignedAgentId: validAssigneeId,
    updatedAt: sql`NOW()` as unknown as Date,
  };
  if (args.status) {
    updateSet.status = args.status;
  }

  const [updated] = await db
    .update(conversations)
    .set(updateSet)
    .where(
      and(
        eq(conversations.id, args.conversationId),
        eq(conversations.accountId, args.accountId),
      ),
    )
    .returning();

  if (!updated) return null;

  publishRealtimeEvent(args.accountId, {
    table: "conversations",
    eventType: "UPDATE",
    new: serializeConversationRealtime(updated),
    old: { id: existing.id, assigned_agent_id: existing.assignedAgentId },
  });

  if (
    validAssigneeId &&
    validAssigneeId !== existing.assignedAgentId &&
    (!args.actorUserId || args.actorUserId !== validAssigneeId)
  ) {
    try {
      const [contact] = await db
        .select({ name: contacts.name, phone: contacts.phone })
        .from(contacts)
        .where(eq(contacts.id, updated.contactId))
        .limit(1);

      let actorName: string | null = null;
      if (args.actorUserId) {
        const [actor] = await db
          .select({ fullName: profiles.fullName })
          .from(profiles)
          .where(eq(profiles.userId, args.actorUserId))
          .limit(1);
        actorName = actor?.fullName ?? null;
      }

      const contactLabel = contact?.name?.trim() || contact?.phone || "a contact";
      const [notif] = await db
        .insert(notifications)
        .values({
          accountId: args.accountId,
          userId: validAssigneeId,
          type: "conversation_assigned",
          conversationId: updated.id,
          contactId: updated.contactId,
          actorUserId: args.actorUserId ?? null,
          title: "New conversation assigned",
          body: `${actorName || "Someone"} assigned you a conversation with ${contactLabel}`,
        })
        .returning();

      if (notif) {
        publishRealtimeEvent(args.accountId, {
          table: "notifications",
          eventType: "INSERT",
          targetUserId: notif.userId,
          new: {
            id: notif.id,
            account_id: notif.accountId,
            user_id: notif.userId,
            type: notif.type,
            conversation_id: notif.conversationId,
            contact_id: notif.contactId,
            actor_user_id: notif.actorUserId,
            title: notif.title,
            body: notif.body,
            read_at: notif.readAt?.toISOString() ?? null,
            created_at: notif.createdAt.toISOString(),
          },
          old: {},
        });
      }
    } catch (err) {
      console.error(
        "[assignConversation] notification creation failed:",
        err instanceof Error ? err.message : err,
      );
    }
  }

  return updated;
}

export function serializeConversationRealtime(
  row: typeof conversations.$inferSelect,
): Record<string, unknown> {
  return {
    id: row.id,
    user_id: row.userId,
    account_id: row.accountId,
    contact_id: row.contactId,
    whatsapp_config_id: row.whatsappConfigId,
    status: row.status,
    assigned_agent_id: row.assignedAgentId,
    last_message_text: row.lastMessageText,
    last_message_at: row.lastMessageAt?.toISOString() ?? null,
    unread_count: row.unreadCount ?? 0,
    ai_autoreply_disabled: row.aiAutoreplyDisabled,
    ai_reply_count: row.aiReplyCount,
    ai_handoff_summary: row.aiHandoffSummary,
    first_inbound_at: row.firstInboundAt?.toISOString() ?? null,
    last_inbound_at: row.lastInboundAt?.toISOString() ?? null,
    last_reply_at: row.lastReplyAt?.toISOString() ?? null,
    closed_at: row.closedAt?.toISOString() ?? null,
    created_at: row.createdAt?.toISOString() ?? null,
    updated_at: row.updatedAt?.toISOString() ?? null,
  };
}
