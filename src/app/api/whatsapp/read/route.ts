import { NextResponse } from 'next/server';
import { requireRole, toErrorResponse } from '@/lib/auth/account';
import {
  checkRateLimit,
  rateLimitResponse,
  RATE_LIMITS,
} from '@/lib/rate-limit';
import { markConversationMessagesRead } from '@/lib/whatsapp/mark-read';
import { getT } from '@/lib/i18n/translate';

const t = getT('Api');

/**
 * POST /api/whatsapp/read
 *
 * Body: { conversation_id: string }
 *
 * Marks the newest unread inbound customer message in the conversation
 * as read on Meta (sending blue ticks to the customer) and mirrors
 * `status = 'read'` onto local customer messages.
 */
export async function POST(request: Request) {
  try {
    const { supabase, accountId, userId } = await requireRole('agent');

    const limit = checkRateLimit(`read:${userId}`, RATE_LIMITS.read);
    if (!limit.success) {
      return rateLimitResponse(limit);
    }

    const body = (await request.json().catch(() => null)) as {
      conversation_id?: unknown;
    } | null;

    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return NextResponse.json(
        { error: t('common.invalidJson') },
        { status: 400 },
      );
    }

    const conversationId =
      typeof body.conversation_id === 'string' ? body.conversation_id.trim() : '';

    if (!conversationId) {
      return NextResponse.json(
        { error: t('common.invalidRequestBody') },
        { status: 400 },
      );
    }

    const result = await markConversationMessagesRead(
      supabase,
      accountId,
      conversationId,
    );

    if (result.ok) {
      return NextResponse.json({
        success: true,
        marked: result.marked,
        ...(result.marked
          ? { message_id: result.messageId }
          : { reason: result.reason }),
      });
    }

    switch (result.reason) {
      case 'conversation_not_found':
        return NextResponse.json(
          { error: t('common.conversationNotFound') },
          { status: 404 },
        );
      case 'meta_error':
        console.error('[whatsapp/read] Meta error:', result.error);
        return NextResponse.json({ error: result.error }, { status: 502 });
      case 'token_corrupted':
      case 'db_error':
        console.error(`[whatsapp/read] ${result.reason}:`, result.error);
        return NextResponse.json(
          { error: t('common.internalServerError') },
          { status: 500 },
        );
    }
  } catch (error) {
    console.error('Error in WhatsApp read POST:', error);
    return toErrorResponse(error);
  }
}
