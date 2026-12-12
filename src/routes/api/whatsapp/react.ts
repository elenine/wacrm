import { and, eq } from 'drizzle-orm';
import { createFileRoute } from '@tanstack/react-router';
import { contacts, conversations, messages } from '@/db/schema';
import { serializeContact } from '@/db/serializers';
import { isUuid } from '@/lib/api/v1/pagination';
import { requireRole, toErrorResponse } from '@/lib/auth/account';
import { requireConversationAccess } from '@/lib/auth/number-access';
import { getT } from '@/lib/i18n/translate';
import {
  removeBusinessReaction,
  setBusinessReaction,
} from '@/lib/inbox/business-reaction';
import {
  checkRateLimit,
  rateLimitResponse,
  RATE_LIMITS,
} from '@/lib/rate-limit';
import { publishRealtimeEvent } from '@/lib/realtime/publish';
import { resolveWhatsAppConfig } from '@/lib/whatsapp/config-lookup';
import { decrypt } from '@/lib/whatsapp/encryption';
import { sendReactionMessage } from '@/lib/whatsapp/meta-api';
import { resolveContactSendTarget } from '@/lib/whatsapp/wa-identity';

const t = getT('Api');

export const Route = createFileRoute('/api/whatsapp/react')({
  server: {
    handlers: {
      POST: async ({ request }) => {
        try {
          const ctx = await requireRole(request, 'agent');

          const limit = checkRateLimit(
            `react:${ctx.userId}`,
            RATE_LIMITS.react,
          );
          if (!limit.success) return rateLimitResponse(limit);

          const body = (await request.json().catch(() => null)) as {
            message_id?: string;
            emoji?: string;
          } | null;

          if (
            !body ||
            typeof body !== 'object' ||
            !body.message_id ||
            typeof body.emoji !== 'string'
          ) {
            return Response.json(
              { error: t('react.idEmojiRequired') },
              { status: 400 },
            );
          }

          if (!isUuid(body.message_id)) {
            return Response.json(
              { error: t('react.messageNotFound') },
              { status: 404 },
            );
          }

          const [row] = await ctx.db
            .select({
              messageId: messages.id,
              metaMessageId: messages.messageId,
              conversationId: messages.conversationId,
              whatsappConfigId: conversations.whatsappConfigId,
              contact: contacts,
            })
            .from(messages)
            .innerJoin(
              conversations,
              eq(messages.conversationId, conversations.id),
            )
            .innerJoin(contacts, eq(conversations.contactId, contacts.id))
            .where(
              and(
                eq(messages.id, body.message_id),
                eq(conversations.accountId, ctx.accountId),
              ),
            )
            .limit(1);

          if (!row) {
            return Response.json(
              { error: t('react.messageNotFound') },
              { status: 404 },
            );
          }

          // Reacting is a send: needs "agent" on the thread's number.
          await requireConversationAccess(ctx, row.conversationId, 'agent');

          if (!row.metaMessageId) {
            return Response.json(
              { error: t('react.notSent') },
              { status: 400 },
            );
          }

          const sendTarget = resolveContactSendTarget(
            serializeContact(row.contact),
          );
          if (!sendTarget) {
            return Response.json(
              { error: t('react.contactNoPhone') },
              { status: 400 },
            );
          }

          const { config, error: configError } = await resolveWhatsAppConfig(
            ctx.db,
            ctx.accountId,
            { configId: row.whatsappConfigId },
          );

          if (configError || !config) {
            return Response.json(
              { error: t('common.whatsappNotConfiguredDot') },
              { status: 400 },
            );
          }

          const accessToken = decrypt(config.access_token);

          try {
            await sendReactionMessage({
              phoneNumberId: config.phone_number_id,
              accessToken,
              to: sendTarget.target,
              targetMessageId: row.metaMessageId,
              emoji: body.emoji,
            });
          } catch (err) {
            const message =
              err instanceof Error
                ? err.message
                : t('react.unknownMetaError');
            console.error('[whatsapp/react] Meta send failed:', message);
            return Response.json(
              { error: t('react.metaError', { message }) },
              { status: 502 },
            );
          }

          if (body.emoji === '') {
            const { error: delError, deleted } = await removeBusinessReaction(
              ctx.db,
              row.messageId,
            );
            if (delError) {
              console.error(
                '[whatsapp/react] DB delete failed:',
                delError.message,
              );
              return Response.json(
                { error: t('react.dbDeleteFailed') },
                { status: 500 },
              );
            }
            for (const item of deleted) {
              publishRealtimeEvent(ctx.accountId, {
                table: 'message_reactions',
                eventType: 'DELETE',
                new: {},
                old: {
                  id: item.id,
                  message_id: item.message_id,
                  conversation_id: item.conversation_id,
                },
              });
            }
          } else {
            const { error: upsertError, reaction, eventType, cleared } =
              await setBusinessReaction(
                ctx.db,
                {
                  messageId: row.messageId,
                  conversationId: row.conversationId,
                },
                ctx.userId,
                body.emoji,
              );

            if (upsertError) {
              console.error(
                '[whatsapp/react] DB upsert failed:',
                upsertError.message,
              );
              return Response.json(
                { error: t('react.dbUpsertFailed') },
                { status: 500 },
              );
            }

            for (const item of cleared) {
              publishRealtimeEvent(ctx.accountId, {
                table: 'message_reactions',
                eventType: 'DELETE',
                new: {},
                old: {
                  id: item.id,
                  message_id: item.message_id,
                  conversation_id: item.conversation_id,
                },
              });
            }

            if (reaction && eventType) {
              publishRealtimeEvent(ctx.accountId, {
                table: 'message_reactions',
                eventType,
                new: reaction as unknown as Record<string, unknown>,
                old: eventType === 'UPDATE' ? { id: reaction.id } : {},
              });
            }
          }

          return Response.json({ success: true });
        } catch (error) {
          console.error('Error in WhatsApp react POST:', error);
          return toErrorResponse(error);
        }
      },
    },
  },
});
