import { and, eq } from 'drizzle-orm';
import type { Db } from '@/db';
import { conversations } from '@/db/schema';
import { serializeConversation } from '@/db/serializers';
import { publishRealtimeEvent } from '@/lib/realtime/publish';

/**
 * Re-open a closed conversation because the customer wrote again
 * (issue #409).
 */
export async function reopenClosedConversation(
  db: Db,
  conversation: { id: string; status?: string | null },
): Promise<boolean> {
  if (conversation.status !== 'closed') return false;

  try {
    const updated = await db
      .update(conversations)
      .set({ status: 'open', updatedAt: new Date() })
      .where(
        and(
          eq(conversations.id, conversation.id),
          eq(conversations.status, 'closed'),
        ),
      )
      .returning();

    if (updated.length > 0) {
      const row = updated[0];
      publishRealtimeEvent(row.accountId, {
        table: 'conversations',
        eventType: 'UPDATE',
        new: serializeConversation(row),
        old: { id: row.id, status: 'closed' },
      });
    }
    return true;
  } catch (error) {
    console.error('Error re-opening conversation:', error);
    return false;
  }
}
