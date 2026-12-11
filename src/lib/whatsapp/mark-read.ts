import { and, desc, eq, isNotNull, lte, ne } from 'drizzle-orm';
import type { Db } from '@/db';
import { conversations, messages } from '@/db/schema';
import { serializeMessage } from '@/db/serializers';
import { publishRealtimeEvent } from '@/lib/realtime/publish';
import { resolveWhatsAppConfig } from '@/lib/whatsapp/config-lookup';
import { decrypt } from '@/lib/whatsapp/encryption';
import { markMessageAsRead } from '@/lib/whatsapp/meta-api';

export const READ_RECEIPT_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;

export type MarkReadResult =
  | { ok: true; marked: true; messageId: string }
  | { ok: true; marked: false; reason: 'no_unread' | 'expired' | 'not_configured' }
  | {
      ok: false;
      marked: false;
      reason: 'conversation_not_found' | 'token_corrupted' | 'meta_error' | 'db_error';
      error: string;
    };

async function markCustomerMessagesReadLocally(
  db: Db,
  accountId: string,
  conversationId: string,
  upToCreatedAt: Date,
): Promise<string | null> {
  try {
    const updated = await db
      .update(messages)
      .set({ status: 'read' })
      .where(
        and(
          eq(messages.conversationId, conversationId),
          eq(messages.senderType, 'customer'),
          ne(messages.status, 'read'),
          lte(messages.createdAt, upToCreatedAt),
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

    return null;
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  }
}

export async function markConversationMessagesRead(
  db: Db,
  accountId: string,
  conversationId: string,
  nowMs = Date.now(),
): Promise<MarkReadResult> {
  const [conversation] = await db
    .select({
      id: conversations.id,
      accountId: conversations.accountId,
      whatsappConfigId: conversations.whatsappConfigId,
    })
    .from(conversations)
    .where(
      and(
        eq(conversations.id, conversationId),
        eq(conversations.accountId, accountId),
      ),
    )
    .limit(1);

  if (!conversation) {
    return {
      ok: false,
      marked: false,
      reason: 'conversation_not_found',
      error: 'Conversation not found',
    };
  }

  let latestUnread:
    | { id: string; messageId: string | null; createdAt: Date | null }
    | undefined;
  try {
    const rows = await db
      .select({
        id: messages.id,
        messageId: messages.messageId,
        createdAt: messages.createdAt,
      })
      .from(messages)
      .where(
        and(
          eq(messages.conversationId, conversation.id),
          eq(messages.senderType, 'customer'),
          ne(messages.status, 'read'),
          isNotNull(messages.messageId),
        ),
      )
      .orderBy(desc(messages.createdAt), desc(messages.id))
      .limit(1);
    latestUnread = rows[0];
  } catch (err) {
    return {
      ok: false,
      marked: false,
      reason: 'db_error',
      error: err instanceof Error ? err.message : String(err),
    };
  }

  if (!latestUnread?.messageId) {
    return { ok: true, marked: false, reason: 'no_unread' };
  }

  const upToDate = latestUnread.createdAt ?? new Date(nowMs);
  const createdAtMs = upToDate.getTime();
  if (Number.isFinite(createdAtMs) && nowMs - createdAtMs > READ_RECEIPT_MAX_AGE_MS) {
    const localErr = await markCustomerMessagesReadLocally(
      db,
      accountId,
      conversation.id,
      upToDate,
    );
    if (localErr) {
      console.warn('[whatsapp/mark-read] expired local update failed:', localErr);
    }
    return { ok: true, marked: false, reason: 'expired' };
  }

  const { config, error: configError } = await resolveWhatsAppConfig(db, accountId, {
    configId: conversation.whatsappConfigId ?? null,
  });

  if (configError || !config) {
    return { ok: true, marked: false, reason: 'not_configured' };
  }

  let accessToken: string;
  try {
    accessToken = decrypt(config.access_token);
  } catch (err) {
    return {
      ok: false,
      marked: false,
      reason: 'token_corrupted',
      error: err instanceof Error ? err.message : 'Token decryption failed',
    };
  }

  try {
    await markMessageAsRead({
      phoneNumberId: config.phone_number_id,
      accessToken,
      messageId: latestUnread.messageId,
    });
  } catch (err) {
    return {
      ok: false,
      marked: false,
      reason: 'meta_error',
      error: err instanceof Error ? err.message : 'Meta API error',
    };
  }

  const updateErr = await markCustomerMessagesReadLocally(
    db,
    accountId,
    conversation.id,
    upToDate,
  );
  if (updateErr) {
    console.warn('[whatsapp/mark-read] DB status mirror failed:', updateErr);
  }

  return {
    ok: true,
    marked: true,
    messageId: latestUnread.messageId,
  };
}
