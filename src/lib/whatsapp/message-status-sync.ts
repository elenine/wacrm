import { and, eq, inArray, lt } from 'drizzle-orm';
import type { Db } from '@/db';
import {
  conversations,
  messages,
  pendingMessageStatuses,
} from '@/db/schema';
import { serializeMessage } from '@/db/serializers';
import { publishRealtimeEvent } from '@/lib/realtime/publish';
import {
  canAdvanceMessageStatus,
  furthestReachableStatus,
  isMessageStatus,
  statusesAdvanceableTo,
} from './message-status';

export interface MessageStatusFailure {
  code: number;
  title: string;
  details: string | null;
}

export interface IncomingMessageStatus {
  wamid: string;
  status: string;
  failure: MessageStatusFailure | null;
  statusAt: string | null;
}

export interface AdvancedMessage {
  id: string;
  conversation_id: string;
}

interface AccountMessage extends AdvancedMessage {
  status: string;
}

export const PENDING_STATUS_TTL_MS = 24 * 60 * 60 * 1000;

async function findAccountMessages(
  db: Db,
  accountId: string,
  wamid: string,
): Promise<AccountMessage[] | null> {
  try {
    const rows = await db
      .select({
        id: messages.id,
        conversation_id: messages.conversationId,
        status: messages.status,
      })
      .from(messages)
      .innerJoin(conversations, eq(messages.conversationId, conversations.id))
      .where(
        and(
          eq(messages.messageId, wamid),
          eq(conversations.accountId, accountId),
        ),
      );

    return rows;
  } catch (error) {
    console.error(
      '[message-status] message lookup failed:',
      error instanceof Error ? error.message : error,
    );
    return null;
  }
}

async function advanceMessages(
  db: Db,
  accountId: string,
  rows: AccountMessage[],
  status: string,
  failure: MessageStatusFailure | null,
): Promise<AdvancedMessage[]> {
  const ids = rows
    .filter((row) => canAdvanceMessageStatus(row.status, status))
    .map((row) => row.id);
  if (ids.length === 0) return [];

  const patch: Partial<typeof messages.$inferInsert> = { status };
  if (status === 'failed' && failure) {
    patch.errorCode = failure.code;
    patch.errorTitle = failure.title;
    patch.errorDetails = failure.details;
  }

  try {
    const updated = await db
      .update(messages)
      .set(patch)
      .where(
        and(
          inArray(messages.id, ids),
          inArray(messages.status, statusesAdvanceableTo(status)),
        ),
      )
      .returning();

    for (const row of updated) {
      publishRealtimeEvent(accountId, {
        table: 'messages',
        eventType: 'UPDATE',
        new: serializeMessage(row),
        old: { id: row.id, conversation_id: row.conversationId },
      });
    }

    return updated.map((row) => ({
      id: row.id,
      conversation_id: row.conversationId,
    }));
  } catch (error) {
    console.error(
      '[message-status] status update failed:',
      error instanceof Error ? error.message : error,
    );
    return [];
  }
}

async function storePendingStatus(
  db: Db,
  accountId: string,
  incoming: IncomingMessageStatus,
): Promise<void> {
  try {
    await db
      .insert(pendingMessageStatuses)
      .values({
        accountId,
        wamid: incoming.wamid,
        status: incoming.status,
        errorCode: incoming.failure?.code ?? null,
        errorTitle: incoming.failure?.title ?? null,
        errorDetails: incoming.failure?.details ?? null,
        statusAt: incoming.statusAt ? new Date(incoming.statusAt) : null,
      })
      .onConflictDoNothing({
        target: [
          pendingMessageStatuses.accountId,
          pendingMessageStatuses.wamid,
          pendingMessageStatuses.status,
        ],
      });
  } catch (error) {
    console.error(
      '[message-status] parking early status failed:',
      error instanceof Error ? error.message : error,
    );
    return;
  }

  try {
    await db
      .delete(pendingMessageStatuses)
      .where(
        lt(
          pendingMessageStatuses.createdAt,
          new Date(Date.now() - PENDING_STATUS_TTL_MS),
        ),
      );
  } catch (error) {
    console.error(
      '[message-status] pruning stale early statuses failed:',
      error instanceof Error ? error.message : error,
    );
  }
}

export async function applyPendingMessageStatuses(
  db: Db,
  accountId: string,
  wamid: string,
): Promise<AdvancedMessage[]> {
  if (!wamid) return [];

  let parked: {
    status: string;
    errorCode: number | null;
    errorTitle: string | null;
    errorDetails: string | null;
  }[];
  try {
    parked = await db
      .select({
        status: pendingMessageStatuses.status,
        errorCode: pendingMessageStatuses.errorCode,
        errorTitle: pendingMessageStatuses.errorTitle,
        errorDetails: pendingMessageStatuses.errorDetails,
      })
      .from(pendingMessageStatuses)
      .where(
        and(
          eq(pendingMessageStatuses.accountId, accountId),
          eq(pendingMessageStatuses.wamid, wamid),
        ),
      );
  } catch (error) {
    console.error(
      '[message-status] early status lookup failed:',
      error instanceof Error ? error.message : error,
    );
    return [];
  }

  if (parked.length === 0) return [];

  const rows = await findAccountMessages(db, accountId, wamid);
  if (!rows || rows.length === 0) return [];

  const advanced: AdvancedMessage[] = [];
  for (const row of rows) {
    const target = furthestReachableStatus(
      row.status,
      parked.map((p) => p.status),
    );
    if (!target) continue;
    const failed = parked.find((p) => p.status === 'failed');
    const failure =
      target === 'failed' && failed && failed.errorCode !== null
        ? {
            code: failed.errorCode,
            title: failed.errorTitle ?? '',
            details: failed.errorDetails,
          }
        : null;
    advanced.push(...(await advanceMessages(db, accountId, [row], target, failure)));
  }

  try {
    await db
      .delete(pendingMessageStatuses)
      .where(
        and(
          eq(pendingMessageStatuses.accountId, accountId),
          eq(pendingMessageStatuses.wamid, wamid),
        ),
      );
  } catch (error) {
    console.error(
      '[message-status] clearing applied early statuses failed:',
      error instanceof Error ? error.message : error,
    );
  }

  return advanced;
}

export async function applyMessageStatus(
  db: Db,
  accountId: string,
  incoming: IncomingMessageStatus,
): Promise<AdvancedMessage[]> {
  if (!isMessageStatus(incoming.status)) return [];
  const rows = await findAccountMessages(db, accountId, incoming.wamid);
  if (!rows) return [];
  if (rows.length > 0) {
    return advanceMessages(db, accountId, rows, incoming.status, incoming.failure);
  }

  await storePendingStatus(db, accountId, incoming);
  return applyPendingMessageStatuses(db, accountId, incoming.wamid);
}
