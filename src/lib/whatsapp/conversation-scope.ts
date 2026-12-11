import { and, eq } from 'drizzle-orm';
import type { Db } from '@/db';
import { conversations } from '@/db/schema';
import { getT } from '@/lib/i18n/translate';

const t = getT('LibErrors');

/**
 * Throw unless `conversationId` is a conversation of `accountId`.
 * Returns the verified conversation id and its linked `whatsapp_config_id`.
 *
 * The message is deliberately the same for "no such conversation" and
 * "not yours" — the engines surface it into automation logs the
 * triggering user can read, and distinguishing the two would confirm
 * whether a given UUID exists.
 */
export async function assertConversationInAccount(
  db: Db,
  conversationId: string,
  accountId: string,
): Promise<{ id: string; whatsapp_config_id: string | null }> {
  let row: { id: string; whatsappConfigId: string | null } | undefined;
  try {
    const rows = await db
      .select({
        id: conversations.id,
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
    row = rows[0];
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    throw new Error(t('send.conversationLookupFailed', { message }));
  }

  if (!row) {
    throw new Error(t('send.conversationNotFound'));
  }

  return {
    id: row.id,
    whatsapp_config_id: row.whatsappConfigId ?? null,
  };
}
