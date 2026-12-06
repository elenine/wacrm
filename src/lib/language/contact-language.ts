import type { SupabaseClient } from '@supabase/supabase-js'
import {
  toPreferredLanguage,
  type PreferredLanguage,
} from './preferred-language'

/**
 * Read a contact's chosen language (migration 061). Best-effort: any
 * failure — a missing row, the column not migrated yet, a DB hiccup —
 * resolves to null so callers (the AI prompt) fall back to "reply in
 * the customer's language" instead of failing the reply.
 */
export async function loadPreferredLanguage(
  db: SupabaseClient,
  accountId: string,
  contactId: string,
): Promise<PreferredLanguage | null> {
  try {
    const { data, error } = await db
      .from('contacts')
      .select('preferred_language')
      .eq('id', contactId)
      .eq('account_id', accountId)
      .maybeSingle()
    if (error || !data) return null
    return toPreferredLanguage(
      (data as { preferred_language?: unknown }).preferred_language,
    )
  } catch {
    return null
  }
}
