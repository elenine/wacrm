import { and, desc, eq, inArray } from 'drizzle-orm';
import type { Db } from '@/db';
import { broadcastRecipients, broadcasts } from '@/db/schema';
import { allowedPredecessors, isRecipientStatus } from '@/lib/broadcast-status';

export const BROADCAST_REPLY_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

export interface RecipientStatusFailure {
  code: number;
  title: string;
  details: string | null;
}

export interface RecipientStatusEvent {
  whatsappMessageId: string;
  status: string;
  occurredAt: string;
  failure: RecipientStatusFailure | null;
}

export type RecipientStatusOutcome = 'updated' | 'skipped' | 'error';

function failureMessage(failure: RecipientStatusFailure): string {
  return (
    `[${failure.code}] ${failure.title}` +
    (failure.details ? `: ${failure.details}` : '')
  );
}

export async function applyBroadcastRecipientStatus(
  db: Db,
  event: RecipientStatusEvent,
): Promise<RecipientStatusOutcome> {
  if (!isRecipientStatus(event.status)) return 'skipped';
  const predecessors = allowedPredecessors(event.status);
  if (predecessors.length === 0) return 'skipped';

  const update: Partial<typeof broadcastRecipients.$inferInsert> = {
    status: event.status,
  };
  const occurredDate = new Date(event.occurredAt);
  if (event.status === 'sent') update.sentAt = occurredDate;
  if (event.status === 'delivered') update.deliveredAt = occurredDate;
  if (event.status === 'read') update.readAt = occurredDate;
  if (event.failure) update.errorMessage = failureMessage(event.failure);

  try {
    const updated = await db
      .update(broadcastRecipients)
      .set(update)
      .where(
        and(
          eq(broadcastRecipients.whatsappMessageId, event.whatsappMessageId),
          inArray(broadcastRecipients.status, predecessors),
        ),
      )
      .returning({ id: broadcastRecipients.id });

    return updated.length > 0 ? 'updated' : 'skipped';
  } catch (error) {
    console.error('Error updating broadcast recipient status:', error);
    return 'error';
  }
}

interface LatestBroadcastRecipient {
  id: string;
  status: string;
  sent_at: string | null;
}

export function isReplyAttributable(
  recipient: LatestBroadcastRecipient,
  now: Date,
): boolean {
  if (!isRecipientStatus(recipient.status)) return false;
  if (!allowedPredecessors('replied').includes(recipient.status)) return false;
  if (!recipient.sent_at) return false;
  const sentAt = Date.parse(recipient.sent_at);
  if (Number.isNaN(sentAt)) return false;
  return now.getTime() - sentAt <= BROADCAST_REPLY_WINDOW_MS;
}

export async function flagBroadcastReply(
  db: Db,
  accountId: string,
  contactId: string,
  now: Date = new Date(),
): Promise<RecipientStatusOutcome> {
  let rows: { id: string; status: string; sentAt: Date | null }[];
  try {
    rows = await db
      .select({
        id: broadcastRecipients.id,
        status: broadcastRecipients.status,
        sentAt: broadcastRecipients.sentAt,
      })
      .from(broadcastRecipients)
      .innerJoin(broadcasts, eq(broadcastRecipients.broadcastId, broadcasts.id))
      .where(
        and(
          eq(broadcastRecipients.contactId, contactId),
          eq(broadcasts.accountId, accountId),
        ),
      )
      .orderBy(desc(broadcastRecipients.createdAt))
      .limit(1);
  } catch (error) {
    console.error('Error fetching latest broadcast recipient:', error);
    return 'error';
  }

  const row = rows[0];
  if (!row) return 'skipped';

  const latest: LatestBroadcastRecipient = {
    id: row.id,
    status: row.status,
    sent_at: row.sentAt?.toISOString() ?? null,
  };
  if (!isReplyAttributable(latest, now)) return 'skipped';

  try {
    const updated = await db
      .update(broadcastRecipients)
      .set({ status: 'replied', repliedAt: now })
      .where(
        and(
          eq(broadcastRecipients.id, latest.id),
          inArray(broadcastRecipients.status, allowedPredecessors('replied')),
        ),
      )
      .returning({ id: broadcastRecipients.id });

    return updated.length > 0 ? 'updated' : 'skipped';
  } catch (updateError) {
    console.error('Error marking broadcast recipient replied:', updateError);
    return 'error';
  }
}
