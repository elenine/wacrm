import { and, eq, isNull, lt, not, sql } from "drizzle-orm";
import type { Db } from "@/db";
import { conversations } from "@/db/schema";

export async function claimAiReplySlot(
  db: Db,
  conversationId: string,
  maxReplies: number,
): Promise<boolean> {
  const claimed = await db
    .update(conversations)
    .set({
      aiReplyCount: sql`${conversations.aiReplyCount} + 1`,
    })
    .where(
      and(
        eq(conversations.id, conversationId),
        lt(conversations.aiReplyCount, maxReplies),
        not(conversations.aiAutoreplyDisabled),
        isNull(conversations.assignedAgentId),
      ),
    )
    .returning({ id: conversations.id });

  return claimed.length > 0;
}
