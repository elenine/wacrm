import { and, eq, ne } from "drizzle-orm";
import type { Db } from "@/db";
import { messageReactions } from "@/db/schema";
import { serializeReaction } from "@/db/serializers";
import type { MessageReaction } from "@/types";
import { isUniqueViolation } from "@/lib/contacts/dedupe";

export interface ReactionGroup {
  emoji: string;
  count: number;
  byBusiness: boolean;
}

export function businessReactionOn(
  reactions: readonly MessageReaction[] | undefined,
  messageId: string,
): MessageReaction | undefined {
  return reactions?.find(
    (r) => r.message_id === messageId && r.actor_type === "agent",
  );
}

export function groupReactions(
  reactions: readonly MessageReaction[],
): ReactionGroup[] {
  const groups = new Map<string, ReactionGroup>();
  for (const r of reactions) {
    const byBusiness = r.actor_type === "agent";
    const existing = groups.get(r.emoji);
    if (existing) {
      existing.count += 1;
      existing.byBusiness = existing.byBusiness || byBusiness;
    } else {
      groups.set(r.emoji, { emoji: r.emoji, count: 1, byBusiness });
    }
  }
  return [...groups.values()];
}

export function withBusinessReaction(
  reactions: readonly MessageReaction[],
  change: {
    messageId: string;
    conversationId: string;
    userId: string;
    emoji: string;
    now: Date;
  },
): MessageReaction[] {
  const current = businessReactionOn(reactions, change.messageId);
  const others = reactions.filter(
    (r) => !(r.message_id === change.messageId && r.actor_type === "agent"),
  );
  if (change.emoji === "") return others;

  const replacement: MessageReaction =
    current && current.actor_id === change.userId
      ? { ...current, emoji: change.emoji }
      : {
          id: `temp-${change.now.getTime()}`,
          message_id: change.messageId,
          conversation_id: change.conversationId,
          actor_type: "agent",
          actor_id: change.userId,
          emoji: change.emoji,
          created_at: change.now.toISOString(),
        };
  return [...others, replacement];
}

export async function removeBusinessReaction(
  db: Db,
  messageId: string,
): Promise<{
  error: { message: string } | null;
  deleted: MessageReaction[];
}> {
  try {
    const deleted = await db
      .delete(messageReactions)
      .where(
        and(
          eq(messageReactions.messageId, messageId),
          eq(messageReactions.actorType, "agent"),
        ),
      )
      .returning();

    return {
      error: null,
      deleted: deleted.map((r) => serializeReaction(r) as MessageReaction),
    };
  } catch (err) {
    return {
      error: { message: err instanceof Error ? err.message : String(err) },
      deleted: [],
    };
  }
}

export async function setBusinessReaction(
  db: Db,
  target: { messageId: string; conversationId: string },
  userId: string,
  emoji: string,
): Promise<{
  error: { message: string } | null;
  reaction: MessageReaction | null;
  eventType: "INSERT" | "UPDATE" | null;
  cleared: MessageReaction[];
}> {
  const maxAttempts = 2;
  let lastError: { message: string } | null = null;
  const clearedAll: MessageReaction[] = [];

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    try {
      const cleared = await db
        .delete(messageReactions)
        .where(
          and(
            eq(messageReactions.messageId, target.messageId),
            eq(messageReactions.actorType, "agent"),
            ne(messageReactions.actorId, userId),
          ),
        )
        .returning();
      for (const row of cleared) {
        clearedAll.push(serializeReaction(row) as MessageReaction);
      }

      const [updated] = await db
        .update(messageReactions)
        .set({ emoji })
        .where(
          and(
            eq(messageReactions.messageId, target.messageId),
            eq(messageReactions.actorType, "agent"),
            eq(messageReactions.actorId, userId),
          ),
        )
        .returning();

      if (updated) {
        return {
          error: null,
          reaction: serializeReaction(updated) as MessageReaction,
          eventType: "UPDATE",
          cleared: clearedAll,
        };
      }

      const [inserted] = await db
        .insert(messageReactions)
        .values({
          messageId: target.messageId,
          conversationId: target.conversationId,
          actorType: "agent",
          actorId: userId,
          emoji,
        })
        .returning();

      return {
        error: null,
        reaction: inserted ? (serializeReaction(inserted) as MessageReaction) : null,
        eventType: "INSERT",
        cleared: clearedAll,
      };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (!isUniqueViolation(err)) {
        return {
          error: { message },
          reaction: null,
          eventType: null,
          cleared: clearedAll,
        };
      }
      lastError = { message };
    }
  }

  return {
    error: lastError,
    reaction: null,
    eventType: null,
    cleared: clearedAll,
  };
}
