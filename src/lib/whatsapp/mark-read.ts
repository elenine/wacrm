import type { SupabaseClient } from '@supabase/supabase-js';
import { resolveWhatsAppConfig } from '@/lib/whatsapp/config-lookup';
import { decrypt } from '@/lib/whatsapp/encryption';
import { markMessageAsRead } from '@/lib/whatsapp/meta-api';

/**
 * Meta only accepts read receipts for messages received within the
 * last 30 days. Older unread rows are marked read locally without
 * calling Meta so historical threads don't retry indefinitely.
 */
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
  supabase: SupabaseClient,
  conversationId: string,
  upToCreatedAt: string,
): Promise<string | null> {
  const { error } = await supabase
    .from('messages')
    .update({ status: 'read' })
    .eq('conversation_id', conversationId)
    .eq('sender_type', 'customer')
    .neq('status', 'read')
    .lte('created_at', upToCreatedAt);

  return error ? error.message : null;
}

/**
 * Send a WhatsApp Cloud API read receipt for the newest unread inbound
 * customer message in `conversationId` and mirror `status = 'read'`
 * onto all unread customer messages in that thread up to that timestamp.
 */
export async function markConversationMessagesRead(
  supabase: SupabaseClient,
  accountId: string,
  conversationId: string,
  nowMs = Date.now(),
): Promise<MarkReadResult> {
  const { data: conversation, error: convError } = await supabase
    .from('conversations')
    .select('id, account_id, whatsapp_config_id')
    .eq('id', conversationId)
    .eq('account_id', accountId)
    .maybeSingle();

  if (convError || !conversation) {
    return {
      ok: false,
      marked: false,
      reason: 'conversation_not_found',
      error: 'Conversation not found',
    };
  }

  const { data: latestUnread, error: msgError } = await supabase
    .from('messages')
    .select('id, message_id, created_at')
    .eq('conversation_id', conversation.id)
    .eq('sender_type', 'customer')
    .neq('status', 'read')
    .not('message_id', 'is', null)
    .order('created_at', { ascending: false })
    .order('id', { ascending: false })
    .limit(1)
    .maybeSingle();

  if (msgError) {
    return {
      ok: false,
      marked: false,
      reason: 'db_error',
      error: msgError.message,
    };
  }

  if (!latestUnread?.message_id) {
    return { ok: true, marked: false, reason: 'no_unread' };
  }

  const createdAtMs = Date.parse(latestUnread.created_at);
  if (Number.isFinite(createdAtMs) && nowMs - createdAtMs > READ_RECEIPT_MAX_AGE_MS) {
    const localErr = await markCustomerMessagesReadLocally(
      supabase,
      conversation.id,
      latestUnread.created_at,
    );
    if (localErr) {
      console.warn('[whatsapp/mark-read] expired local update failed:', localErr);
    }
    return { ok: true, marked: false, reason: 'expired' };
  }

  const { config, error: configError } = await resolveWhatsAppConfig<{
    id?: string;
    phone_number_id: string;
    access_token: string;
  }>(supabase, accountId, {
    configId: (conversation as { whatsapp_config_id?: string | null }).whatsapp_config_id ?? null,
    select: 'id, phone_number_id, access_token, is_default, created_at',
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
      messageId: latestUnread.message_id,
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
    supabase,
    conversation.id,
    latestUnread.created_at,
  );
  if (updateErr) {
    console.warn('[whatsapp/mark-read] DB status mirror failed:', updateErr);
  }

  return {
    ok: true,
    marked: true,
    messageId: latestUnread.message_id,
  };
}
