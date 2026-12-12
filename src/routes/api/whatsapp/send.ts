import { and, asc, eq } from 'drizzle-orm';
import { createFileRoute } from '@tanstack/react-router';
import type { Db } from '@/db';
import { contacts, conversations } from '@/db/schema';
import { serializeConversation } from '@/db/serializers';
import { isUuid } from '@/lib/api/v1/pagination';
import { requireRole, toErrorResponse } from '@/lib/auth/account';
import {
  contactVisibilitySql,
  loadNumberAccess,
  requireConversationAccess,
  requireNumberRole,
} from '@/lib/auth/number-access';
import { isUniqueViolation } from '@/lib/contacts/dedupe';
import { getT } from '@/lib/i18n/translate';
import {
  checkRateLimit,
  rateLimitResponse,
  RATE_LIMITS,
} from '@/lib/rate-limit';
import { publishRealtimeEvent } from '@/lib/realtime/publish';
import { resolveWhatsAppConfig } from '@/lib/whatsapp/config-lookup';
import type { InteractiveMessagePayload } from '@/lib/whatsapp/interactive';
import { markConversationMessagesRead } from '@/lib/whatsapp/mark-read';
import {
  sendMessageToConversation,
  SendMessageError,
  validateSendMessageParams,
} from '@/lib/whatsapp/send-message';

const t = getT('Api');

async function findOrCreateConversation(
  db: Db,
  accountId: string,
  userId: string,
  contactId: string,
  whatsappConfigId: string | null,
): Promise<string | null> {
  const findExisting = async () => {
    const conds = [
      eq(conversations.accountId, accountId),
      eq(conversations.contactId, contactId),
    ];
    if (whatsappConfigId) {
      conds.push(eq(conversations.whatsappConfigId, whatsappConfigId));
    }
    const rows = await db
      .select({ id: conversations.id })
      .from(conversations)
      .where(and(...conds))
      .orderBy(asc(conversations.createdAt))
      .limit(1);
    return rows[0]?.id ?? null;
  };

  const existingId = await findExisting();
  if (existingId) return existingId;

  try {
    const [created] = await db
      .insert(conversations)
      .values({
        accountId,
        userId,
        contactId,
        whatsappConfigId: whatsappConfigId ?? null,
      })
      .returning();

    if (created) {
      publishRealtimeEvent(accountId, {
        table: 'conversations',
        eventType: 'INSERT',
        new: serializeConversation(created),
        old: {},
      });
      return created.id;
    }
    return null;
  } catch (error) {
    if (isUniqueViolation(error)) {
      const racedId = await findExisting();
      if (racedId) return racedId;
    }
    console.error(
      'Error creating conversation for contact send:',
      error instanceof Error ? error.message : error,
    );
    return null;
  }
}

export const Route = createFileRoute('/api/whatsapp/send')({
  server: {
    handlers: {
      POST: async ({ request }) => {
        try {
          const ctx = await requireRole(request, 'agent');

          const limit = checkRateLimit(
            `send:${ctx.userId}`,
            RATE_LIMITS.send,
          );
          if (!limit.success) return rateLimitResponse(limit);

          const body = (await request.json().catch(() => null)) as Record<
            string,
            unknown
          > | null;
          if (!body || typeof body !== 'object' || Array.isArray(body)) {
            return Response.json(
              { error: t('common.invalidJson') },
              { status: 400 },
            );
          }

          const conversationIdInput =
            typeof body.conversation_id === 'string'
              ? body.conversation_id.trim()
              : '';
          const contactIdInput =
            typeof body.contact_id === 'string' ? body.contact_id.trim() : '';
          const messageType =
            typeof body.message_type === 'string' ? body.message_type : '';
          const contentText =
            typeof body.content_text === 'string' ? body.content_text : null;
          const mediaUrl =
            typeof body.media_url === 'string' ? body.media_url : null;
          const filename =
            typeof body.filename === 'string' ? body.filename : null;
          const templateName =
            typeof body.template_name === 'string' ? body.template_name : null;
          const templateLanguage =
            typeof body.template_language === 'string'
              ? body.template_language
              : null;
          const templateParams = Array.isArray(body.template_params)
            ? body.template_params.filter(
                (p): p is string => typeof p === 'string',
              )
            : undefined;
          const templateMessageParams = body.template_message_params;
          const interactivePayload =
            (body.interactive_payload as InteractiveMessagePayload | null) ??
            null;
          const replyToMessageId =
            typeof body.reply_to_message_id === 'string'
              ? body.reply_to_message_id
              : null;
          const whatsappConfigId =
            typeof body.whatsapp_config_id === 'string'
              ? body.whatsapp_config_id
              : null;

          if ((!conversationIdInput && !contactIdInput) || !messageType) {
            return Response.json(
              { error: t('send.idsRequired') },
              { status: 400 },
            );
          }

          try {
            validateSendMessageParams({
              messageType,
              contentText,
              mediaUrl,
              templateName,
              interactivePayload,
            });
          } catch (err) {
            if (err instanceof SendMessageError) {
              return Response.json(
                { error: err.message },
                { status: err.status },
              );
            }
            throw err;
          }

          let conversationId: string | null = null;

          if (conversationIdInput) {
            if (!isUuid(conversationIdInput)) {
              return Response.json(
                { error: t('common.conversationNotFound') },
                { status: 404 },
              );
            }
            // Sending needs "agent" on the number the thread belongs to.
            // Unknown and not-yours threads both come back as 404.
            await requireConversationAccess(ctx, conversationIdInput, 'agent');
            conversationId = conversationIdInput;
          } else {
            if (!isUuid(contactIdInput)) {
              return Response.json(
                { error: t('send.contactNotFound') },
                { status: 404 },
              );
            }
            const numberAccess = await loadNumberAccess(ctx);
            const [contactRow] = await ctx.db
              .select({ id: contacts.id })
              .from(contacts)
              .where(
                and(
                  eq(contacts.id, contactIdInput),
                  eq(contacts.accountId, ctx.accountId),
                  contactVisibilitySql(numberAccess, ctx.userId),
                ),
              )
              .limit(1);

            if (!contactRow) {
              return Response.json(
                { error: t('send.contactNotFound') },
                { status: 404 },
              );
            }

            const requestedConfigId =
              whatsappConfigId && whatsappConfigId.trim()
                ? whatsappConfigId.trim()
                : null;

            const { config } = await resolveWhatsAppConfig(
              ctx.db,
              ctx.accountId,
              {
                configId: requestedConfigId,
                strict: Boolean(requestedConfigId),
              },
            );

            if (!config) {
              return Response.json(
                { error: t('common.whatsappNotConfigured') },
                { status: 400 },
              );
            }

            await requireNumberRole(ctx, config.id ?? null, 'agent');

            const resolved = await findOrCreateConversation(
              ctx.db,
              ctx.accountId,
              ctx.userId,
              contactRow.id,
              config.id ?? null,
            );
            if (!resolved) {
              return Response.json(
                { error: t('send.openConversationFailed') },
                { status: 500 },
              );
            }
            conversationId = resolved;
          }

          if (!conversationId) {
            return Response.json(
              { error: t('common.conversationNotFound') },
              { status: 404 },
            );
          }

          try {
            const result = await sendMessageToConversation(
              ctx.db,
              ctx.accountId,
              {
                conversationId,
                messageType,
                contentText,
                mediaUrl,
                filename,
                templateName,
                templateLanguage,
                templateParams,
                templateMessageParams,
                interactivePayload,
                replyToMessageId,
                senderId: ctx.userId,
              },
            );

            try {
              await markConversationMessagesRead(
                ctx.db,
                ctx.accountId,
                conversationId,
              );
            } catch (err) {
              console.warn(
                '[whatsapp/send] best-effort mark-read failed:',
                err instanceof Error ? err.message : err,
              );
            }

            return Response.json({
              success: true,
              conversation_id: conversationId,
              message_id: result.messageId,
              whatsapp_message_id: result.whatsappMessageId,
            });
          } catch (err) {
            if (err instanceof SendMessageError) {
              return Response.json(
                { error: err.message },
                { status: err.status },
              );
            }
            throw err;
          }
        } catch (error) {
          console.error('Error in WhatsApp send POST:', error);
          return toErrorResponse(error);
        }
      },
    },
  },
});
