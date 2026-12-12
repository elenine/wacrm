import { createFileRoute } from '@tanstack/react-router';
import { isUuid } from '@/lib/api/v1/pagination';
import { requireRole, toErrorResponse } from '@/lib/auth/account';
import { requireConversationAccess } from '@/lib/auth/number-access';
import { getT } from '@/lib/i18n/translate';
import {
  checkRateLimit,
  rateLimitResponse,
  RATE_LIMITS,
} from '@/lib/rate-limit';
import { markConversationMessagesRead } from '@/lib/whatsapp/mark-read';

const t = getT('Api');

export const Route = createFileRoute('/api/whatsapp/read')({
  server: {
    handlers: {
      POST: async ({ request }) => {
        try {
          const ctx = await requireRole(request, 'agent');

          const limit = checkRateLimit(
            `read:${ctx.userId}`,
            RATE_LIMITS.read,
          );
          if (!limit.success) return rateLimitResponse(limit);

          const body = (await request.json().catch(() => null)) as {
            conversation_id?: unknown;
          } | null;

          if (!body || typeof body !== 'object' || Array.isArray(body)) {
            return Response.json(
              { error: t('common.invalidJson') },
              { status: 400 },
            );
          }

          const conversationId =
            typeof body.conversation_id === 'string'
              ? body.conversation_id.trim()
              : '';

          if (!conversationId) {
            return Response.json(
              { error: t('common.invalidRequestBody') },
              { status: 400 },
            );
          }

          if (!isUuid(conversationId)) {
            return Response.json(
              { error: t('common.conversationNotFound') },
              { status: 404 },
            );
          }

          await requireConversationAccess(ctx, conversationId, 'agent');

          const result = await markConversationMessagesRead(
            ctx.db,
            ctx.accountId,
            conversationId,
          );

          if (result.ok) {
            return Response.json({
              success: true,
              marked: result.marked,
              ...(result.marked
                ? { message_id: result.messageId }
                : { reason: result.reason }),
            });
          }

          switch (result.reason) {
            case 'conversation_not_found':
              return Response.json(
                { error: t('common.conversationNotFound') },
                { status: 404 },
              );
            case 'meta_error':
              console.error('[whatsapp/read] Meta error:', result.error);
              return Response.json({ error: result.error }, { status: 502 });
            case 'token_corrupted':
            case 'db_error':
              console.error(
                `[whatsapp/read] ${result.reason}:`,
                result.error,
              );
              return Response.json(
                { error: t('common.internalServerError') },
                { status: 500 },
              );
          }
        } catch (error) {
          console.error('Error in WhatsApp read POST:', error);
          return toErrorResponse(error);
        }
      },
    },
  },
});
