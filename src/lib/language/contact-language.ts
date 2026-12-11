import { and, eq } from 'drizzle-orm';
import type { Db } from '@/db';
import { contacts } from '@/db/schema';
import {
  toPreferredLanguage,
  type PreferredLanguage,
} from './preferred-language';

/**
 * Read a contact's chosen language (migration 061). Best-effort: any
 * failure resolves to null so callers (the AI prompt) fall back to
 * "reply in the customer's language" instead of failing the reply.
 */
export async function loadPreferredLanguage(
  db: Db,
  accountId: string,
  contactId: string,
): Promise<PreferredLanguage | null> {
  try {
    const [row] = await db
      .select({ preferredLanguage: contacts.preferredLanguage })
      .from(contacts)
      .where(
        and(eq(contacts.id, contactId), eq(contacts.accountId, accountId)),
      )
      .limit(1);
    if (!row) return null;
    return toPreferredLanguage(row.preferredLanguage);
  } catch {
    return null;
  }
}
