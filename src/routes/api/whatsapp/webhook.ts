import { and, asc, eq, inArray, ne, sql } from 'drizzle-orm';
import { createFileRoute } from '@tanstack/react-router';
import { getDb, type Db } from '@/db';
import {
  contacts,
  conversations,
  messageReactions,
  messages,
  profiles,
  whatsappConfig,
  whatsappNumberSettings,
} from '@/db/schema';
import {
  serializeConversation,
  serializeMessage,
  serializeReaction,
} from '@/db/serializers';
import { assignConversation } from '@/db/services/conversations';
import { listGrantsForNumber } from '@/db/services/number-access';
import {
  bumpConversationOnInbound,
  claimFirstInboundMessage,
} from '@/db/services/whatsapp';
import { dispatchInboundToAiReply } from '@/lib/ai/auto-reply';
import {
  resumeAwaitingReply,
  runAutomationsForTrigger,
} from '@/lib/automations/engine';
import { findExistingContact, isUniqueViolation } from '@/lib/contacts/dedupe';
import { reopenClosedConversation } from '@/lib/conversations/reopen';
import { dispatchInboundToFlows } from '@/lib/flows/engine';
import { engineSendText } from '@/lib/flows/meta-send';
import {
  applyLanguageChoice,
  maybeSendLanguagePicker,
} from '@/lib/language/picker';
import { parseLanguageReplyId } from '@/lib/language/preferred-language';
import { pickLeastBusy, pickRoundRobin } from '@/lib/numbers/auto-assign';
import { isOpenAt } from '@/lib/numbers/business-hours';
import {
  DEFAULT_NUMBER_SETTINGS,
  loadNumberSettings,
  type NumberSettings,
} from '@/lib/numbers/settings';
import { publishRealtimeEvent } from '@/lib/realtime/publish';
import { runInBackground } from '@/lib/runtime-context';
import { dispatchWebhookEvent } from '@/lib/webhooks/deliver';
import {
  applyBroadcastRecipientStatus,
  flagBroadcastReply,
} from '@/lib/whatsapp/broadcast-recipient-webhook';
import { decrypt, encrypt, isLegacyFormat } from '@/lib/whatsapp/encryption';
import { applyMessageStatus } from '@/lib/whatsapp/message-status-sync';
import { getMediaUrl } from '@/lib/whatsapp/meta-api';
import { mirrorInboundMedia } from '@/lib/whatsapp/mirror-inbound-media';
import { normalizePhone } from '@/lib/whatsapp/phone-utils';
import {
  handleTemplateWebhookChange,
  isTemplateWebhookField,
} from '@/lib/whatsapp/template-webhook';
import {
  hasUsableIdentity,
  identityDisplayName,
  resolveInboundIdentity,
  type WaContactPayload,
  type WaIdentity,
} from '@/lib/whatsapp/wa-identity';
import { readCappedBody } from '@/lib/whatsapp/webhook-body';
import {
  verifyMetaWebhookSignature,
  verifyTokenMatches,
} from '@/lib/whatsapp/webhook-signature';

interface MetaError {
  code: number;
  title: string;
  message?: string;
  error_data?: { details?: string };
  href?: string;
}

interface WhatsAppMessage {
  id: string;
  from?: string;
  from_user_id?: string;
  from_parent_user_id?: string;
  timestamp: string;
  type: string;
  text?: { body: string };
  image?: { id: string; mime_type: string; caption?: string };
  video?: { id: string; mime_type: string; caption?: string };
  document?: {
    id: string;
    mime_type: string;
    filename?: string;
    caption?: string;
  };
  audio?: { id: string; mime_type: string };
  sticker?: { id: string; mime_type: string };
  location?: {
    latitude: number;
    longitude: number;
    name?: string;
    address?: string;
  };
  reaction?: { message_id: string; emoji: string };
  interactive?: {
    type: 'button_reply' | 'list_reply';
    button_reply?: { id: string; title: string };
    list_reply?: { id: string; title: string; description?: string };
  };
  button?: { text?: string; payload?: string };
  context?: { id: string };
  errors?: MetaError[];
}

interface WhatsAppWebhookEntry {
  id: string;
  changes: Array<{
    value: {
      messaging_product: string;
      metadata: {
        display_phone_number: string;
        phone_number_id: string;
      };
      contacts?: Array<{
        profile: { name?: string; username?: string };
        wa_id?: string;
        user_id?: string;
        parent_user_id?: string;
      }>;
      messages?: WhatsAppMessage[];
      statuses?: Array<{
        id: string;
        status: string;
        timestamp: string;
        recipient_id: string;
        errors?: MetaError[];
      }>;
    };
    field: string;
  }>;
}

export const Route = createFileRoute('/api/whatsapp/webhook')({
  server: {
    handlers: {
      GET: async ({ request }) => {
        try {
          const { searchParams } = new URL(request.url);
          const mode = searchParams.get('hub.mode');
          const challenge = searchParams.get('hub.challenge');
          const verifyToken = searchParams.get('hub.verify_token');

          if (mode !== 'subscribe' || !challenge || !verifyToken) {
            return Response.json(
              { error: 'Missing verification parameters' },
              { status: 400 },
            );
          }

          const db = getDb();
          let configs: { id: string; verifyToken: string | null }[];
          try {
            configs = await db
              .select({
                id: whatsappConfig.id,
                verifyToken: whatsappConfig.verifyToken,
              })
              .from(whatsappConfig);
          } catch (configError) {
            console.error(
              'Error fetching configs for verification:',
              configError,
            );
            return Response.json(
              { error: 'Verification failed' },
              { status: 403 },
            );
          }

          let matchedConfig: { id: string; verifyToken: string | null } | null =
            null;
          for (const config of configs) {
            if (!config.verifyToken) continue;
            try {
              if (verifyTokenMatches(decrypt(config.verifyToken), verifyToken)) {
                matchedConfig = config;
                break;
              }
            } catch {
              // Malformed / wrong-key token row — skip and keep checking.
            }
          }

          if (matchedConfig) {
            if (
              matchedConfig.verifyToken &&
              isLegacyFormat(matchedConfig.verifyToken)
            ) {
              const matchedId = matchedConfig.id;
              runInBackground(async () => {
                try {
                  await db
                    .update(whatsappConfig)
                    .set({ verifyToken: encrypt(verifyToken) })
                    .where(eq(whatsappConfig.id, matchedId));
                } catch (err) {
                  console.warn(
                    '[webhook] verify_token GCM upgrade failed:',
                    err instanceof Error ? err.message : err,
                  );
                }
              });
            }

            return new Response(challenge, {
              status: 200,
              headers: { 'Content-Type': 'text/plain' },
            });
          }

          return Response.json(
            { error: 'Verification token mismatch' },
            { status: 403 },
          );
        } catch (error) {
          console.error('Error in webhook GET verification:', error);
          return Response.json(
            { error: 'Internal server error' },
            { status: 500 },
          );
        }
      },

      POST: async ({ request }) => {
        const rawBody = await readCappedBody(request);
        if (rawBody === null) {
          console.warn('[webhook] rejected oversized payload');
          return Response.json(
            { error: 'Payload too large' },
            { status: 413 },
          );
        }
        const signature = request.headers.get('x-hub-signature-256');

        if (!verifyMetaWebhookSignature(rawBody, signature)) {
          console.warn('[webhook] rejected request with invalid signature');
          return Response.json(
            { error: 'Invalid signature' },
            { status: 401 },
          );
        }

        let body: { entry?: WhatsAppWebhookEntry[] };
        try {
          body = JSON.parse(rawBody);
        } catch {
          return Response.json({ error: 'Invalid JSON' }, { status: 400 });
        }

        runInBackground(async () => {
          try {
            await processWebhook(body);
          } catch (error) {
            console.error('Error processing webhook:', error);
          }
        });

        return Response.json({ status: 'received' }, { status: 200 });
      },
    },
  },
});

async function resolveAccountForPhoneNumber(
  db: Db,
  phoneNumberId: string | undefined,
): Promise<string | null> {
  if (!phoneNumberId) return null;
  try {
    const rows = await db
      .select({ accountId: whatsappConfig.accountId })
      .from(whatsappConfig)
      .where(eq(whatsappConfig.phoneNumberId, phoneNumberId));

    if (rows.length !== 1) {
      console.error(
        `Status update for phone_number_id ${phoneNumberId} matched ${rows.length} configs; message statuses skipped`,
      );
      return null;
    }
    return rows[0].accountId;
  } catch (error) {
    console.error(
      'Error resolving account for status update:',
      phoneNumberId,
      error,
    );
    return null;
  }
}

function metaTimestampToIso(timestamp: string): string | null {
  const seconds = Number.parseInt(timestamp, 10);
  return Number.isFinite(seconds)
    ? new Date(seconds * 1000).toISOString()
    : null;
}

async function processWebhook(body: { entry?: WhatsAppWebhookEntry[] }) {
  if (!body.entry) return;
  const db = getDb();

  for (const entry of body.entry) {
    for (const change of entry.changes) {
      if (isTemplateWebhookField(change.field)) {
        await handleTemplateWebhookChange(
          {
            field: change.field,
            value: change.value as unknown,
            wabaId: entry.id,
          },
          db,
        );
        continue;
      }

      const value = change.value;

      if (value.statuses) {
        const statusAccountId = await resolveAccountForPhoneNumber(
          db,
          value.metadata?.phone_number_id,
        );
        for (const status of value.statuses) {
          await handleStatusUpdate(db, status, statusAccountId);
        }
      }

      if (!value.messages || !value.contacts) continue;

      const phoneNumberId = value.metadata.phone_number_id;

      let configRows: (typeof whatsappConfig.$inferSelect)[];
      try {
        configRows = await db
          .select()
          .from(whatsappConfig)
          .where(eq(whatsappConfig.phoneNumberId, phoneNumberId));
      } catch (configError) {
        console.error(
          'Error fetching whatsapp_config for phone_number_id:',
          phoneNumberId,
          configError,
        );
        continue;
      }

      if (configRows.length === 0) {
        console.error('No config found for phone_number_id:', phoneNumberId);
        continue;
      }

      if (configRows.length > 1) {
        console.error(
          `Multiple configs (${configRows.length}) found for phone_number_id:`,
          phoneNumberId,
          '— inbound message dropped. Resolve duplicates so each number maps to a single account.',
          'Account owners:',
          configRows.map((r) => `${r.accountId} (admin ${r.userId})`),
        );
        continue;
      }

      const config = configRows[0];
      const decryptedAccessToken = decrypt(config.accessToken);

      for (let i = 0; i < value.messages.length; i++) {
        const message = value.messages[i];
        const contact = value.contacts[i] || value.contacts[0];

        await processMessage(
          db,
          message,
          contact,
          config.accountId,
          config.id ?? null,
          config.userId,
          decryptedAccessToken,
          config.mirrorInboundMedia !== false,
          config.languagePickerEnabled === true,
        );
      }
    }
  }
}

async function handleStatusUpdate(
  db: Db,
  status: {
    id: string;
    status: string;
    timestamp: string;
    recipient_id: string;
    errors?: MetaError[];
  },
  accountId: string | null,
) {
  const failure =
    status.status === 'failed' && status.errors?.[0]
      ? {
          code: status.errors[0].code,
          title: status.errors[0].title,
          details: status.errors[0].error_data?.details ?? null,
        }
      : null;

  if (failure) {
    console.warn(
      `WhatsApp message ${status.id} failed: [${failure.code}] ${failure.title}` +
        (failure.details ? ` — ${failure.details}` : ''),
    );
  }

  const advancedMessages = accountId
    ? await applyMessageStatus(db, accountId, {
        wamid: status.id,
        status: status.status,
        failure,
        statusAt: metaTimestampToIso(status.timestamp),
      })
    : [];

  await applyBroadcastRecipientStatus(db, {
    whatsappMessageId: status.id,
    status: status.status,
    occurredAt: new Date(parseInt(status.timestamp, 10) * 1000).toISOString(),
    failure,
  });

  if (!accountId) return;
  for (const advanced of advancedMessages) {
    await dispatchWebhookEvent(db, accountId, 'message.status_updated', {
      whatsapp_message_id: status.id,
      conversation_id: advanced.conversation_id,
      status: status.status,
    });
  }
}

async function flagBroadcastReplyIfAny(
  db: Db,
  accountId: string,
  contactId: string,
) {
  try {
    await flagBroadcastReply(db, accountId, contactId);
  } catch (err) {
    console.error('flagBroadcastReplyIfAny failed:', err);
  }
}

async function lookupInternalIdByMetaId(
  db: Db,
  metaId: string,
  conversationId: string,
): Promise<string | null> {
  try {
    const [row] = await db
      .select({ id: messages.id })
      .from(messages)
      .where(
        and(
          eq(messages.messageId, metaId),
          eq(messages.conversationId, conversationId),
        ),
      )
      .limit(1);
    return row?.id ?? null;
  } catch (error) {
    console.error(
      '[webhook] lookupInternalIdByMetaId failed:',
      error instanceof Error ? error.message : error,
    );
    return null;
  }
}

async function handleReaction(
  db: Db,
  accountId: string,
  message: WhatsAppMessage,
  conversationId: string,
  contactId: string,
) {
  const reaction = message.reaction;
  if (!reaction?.message_id) return;

  const targetInternalId = await lookupInternalIdByMetaId(
    db,
    reaction.message_id,
    conversationId,
  );
  if (!targetInternalId) {
    console.warn(
      '[webhook] reaction target message not found; skipping',
      reaction.message_id,
    );
    return;
  }

  if (!reaction.emoji) {
    try {
      const deleted = await db
        .delete(messageReactions)
        .where(
          and(
            eq(messageReactions.messageId, targetInternalId),
            eq(messageReactions.actorType, 'customer'),
            eq(messageReactions.actorId, contactId),
          ),
        )
        .returning();

      for (const row of deleted) {
        const serialized = serializeReaction(row);
        publishRealtimeEvent(accountId, {
          table: 'message_reactions',
          eventType: 'DELETE',
          new: {},
          old: {
            id: serialized.id,
            message_id: serialized.message_id,
            conversation_id: serialized.conversation_id,
          },
        });
      }
    } catch (delError) {
      console.error(
        '[webhook] reaction delete failed:',
        delError instanceof Error ? delError.message : delError,
      );
    }
    return;
  }

  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const [updated] = await db
        .update(messageReactions)
        .set({ emoji: reaction.emoji })
        .where(
          and(
            eq(messageReactions.messageId, targetInternalId),
            eq(messageReactions.actorType, 'customer'),
            eq(messageReactions.actorId, contactId),
          ),
        )
        .returning();

      if (updated) {
        const serialized = serializeReaction(updated);
        publishRealtimeEvent(accountId, {
          table: 'message_reactions',
          eventType: 'UPDATE',
          new: serialized as unknown as Record<string, unknown>,
          old: { id: serialized.id },
        });
        return;
      }

      const [inserted] = await db
        .insert(messageReactions)
        .values({
          messageId: targetInternalId,
          conversationId,
          actorType: 'customer',
          actorId: contactId,
          emoji: reaction.emoji,
        })
        .returning();

      if (inserted) {
        publishRealtimeEvent(accountId, {
          table: 'message_reactions',
          eventType: 'INSERT',
          new: serializeReaction(inserted) as unknown as Record<string, unknown>,
          old: {},
        });
      }
      return;
    } catch (upsertError) {
      if (!isUniqueViolation(upsertError) || attempt === 1) {
        console.error(
          '[webhook] reaction upsert failed:',
          upsertError instanceof Error ? upsertError.message : upsertError,
        );
        return;
      }
    }
  }
}

async function processMessage(
  db: Db,
  message: WhatsAppMessage,
  contact: WaContactPayload | undefined,
  accountId: string,
  whatsappConfigId: string | null,
  configOwnerUserId: string,
  accessToken: string,
  mirrorMedia: boolean,
  languagePickerEnabled = false,
) {
  const identity = resolveInboundIdentity(message, contact);
  if (!hasUsableIdentity(identity)) {
    console.error(
      '[webhook] inbound message carries neither a phone number nor a BSUID; skipping:',
      message.id,
    );
    return;
  }

  const contactOutcome = await findOrCreateContact(
    db,
    accountId,
    configOwnerUserId,
    identity,
  );
  if (!contactOutcome) return;
  const contactRecord = contactOutcome.contact;

  const convResult = await findOrCreateConversation(
    db,
    accountId,
    configOwnerUserId,
    contactRecord.id,
    whatsappConfigId,
  );
  if (!convResult) return;
  const conversation = convResult.conversation;

  if (convResult.created) {
    publishRealtimeEvent(accountId, {
      table: 'conversations',
      eventType: 'INSERT',
      new: serializeConversation(conversation),
      old: {},
    });
    await dispatchWebhookEvent(db, accountId, 'conversation.created', {
      conversation_id: conversation.id,
      contact_id: contactRecord.id,
    });
  }

  if (message.type === 'reaction') {
    await handleReaction(db, accountId, message, conversation.id, contactRecord.id);
    return;
  }

  const {
    contentText,
    mediaUrl,
    mediaType,
    interactiveReplyId,
    errorCode,
    errorTitle,
    errorDetails,
  } = await parseMessageContent(
    message,
    accessToken,
    mirrorMedia ? { accountId } : null,
  );

  let replyToInternalId: string | null = null;
  if (message.context?.id) {
    replyToInternalId = await lookupInternalIdByMetaId(
      db,
      message.context.id,
      conversation.id,
    );
    if (!replyToInternalId) {
      console.warn(
        '[webhook] reply context parent not found:',
        message.context.id,
      );
    }
  }

  const ALLOWED_CONTENT_TYPES = new Set([
    'text',
    'image',
    'document',
    'audio',
    'video',
    'location',
    'template',
    'interactive',
  ]);
  const contentType = ALLOWED_CONTENT_TYPES.has(message.type)
    ? message.type
    : message.type === 'sticker'
      ? 'image'
      : message.type === 'button'
        ? 'interactive'
        : 'text';

  const receivedAtDate = new Date(parseInt(message.timestamp, 10) * 1000);
  const receivedAt = receivedAtDate.toISOString();

  let insertedRows: (typeof messages.$inferSelect)[];
  try {
    insertedRows = await db
      .insert(messages)
      .values({
        conversationId: conversation.id,
        senderType: 'customer',
        contentType,
        contentText,
        mediaUrl,
        mediaType,
        messageId: message.id,
        status: 'delivered',
        createdAt: receivedAtDate,
        replyToMessageId: replyToInternalId,
        interactiveReplyId,
        errorCode,
        errorTitle,
        errorDetails,
      })
      .onConflictDoNothing({
        target: [messages.conversationId, messages.messageId],
      })
      .returning();
  } catch (msgError) {
    console.error('Error inserting message:', msgError);
    return;
  }

  if (!insertedRows || insertedRows.length === 0) {
    console.info(
      '[webhook] duplicate inbound message ignored (idempotent replay):',
      message.id,
    );
    return;
  }

  publishRealtimeEvent(accountId, {
    table: 'messages',
    eventType: 'INSERT',
    new: serializeMessage(insertedRows[0]),
    old: {},
  });

  const isFirstInboundMessage = await claimFirstInboundMessage(
    db,
    {
      id: conversation.id,
      first_inbound_at: conversation.firstInboundAt?.toISOString() ?? null,
    },
    receivedAt,
  );

  try {
    await bumpConversationOnInbound(
      db,
      conversation.id,
      contentText || `[${message.type}]`,
    );
  } catch (convError) {
    console.error('Error updating conversation:', convError);
  }

  const wasReopened = await reopenClosedConversation(db, {
    id: conversation.id,
    status: conversation.status,
  });

  // Broadcast fresh conversation snapshot after unread bump + first_inbound + reopen.
  try {
    const [freshConv] = await db
      .select()
      .from(conversations)
      .where(
        and(
          eq(conversations.id, conversation.id),
          eq(conversations.accountId, accountId),
        ),
      )
      .limit(1);
    if (freshConv) {
      publishRealtimeEvent(accountId, {
        table: 'conversations',
        eventType: 'UPDATE',
        new: serializeConversation(freshConv),
        old: { id: freshConv.id },
      });
    }
  } catch {
    // Best-effort realtime broadcast
  }

  await flagBroadcastReplyIfAny(db, accountId, contactRecord.id);

  let numberSettings = DEFAULT_NUMBER_SETTINGS;
  try {
    if (whatsappConfigId) {
      numberSettings = await loadNumberSettings(db, whatsappConfigId);
    }
  } catch (err) {
    console.error('[webhook] loadNumberSettings failed:', err);
  }

  if (
    whatsappConfigId &&
    numberSettings.autoAssignMode !== 'off' &&
    !conversation.assignedAgentId &&
    (convResult.created || wasReopened)
  ) {
    await runInboundAutoAssign(db, {
      accountId,
      whatsappConfigId,
      conversationId: conversation.id,
      settings: numberSettings,
    });
  }

  if (
    numberSettings.businessHoursEnabled &&
    numberSettings.awayMessageEnabled &&
    numberSettings.awayMessageText &&
    !isOpenAt(numberSettings, receivedAtDate)
  ) {
    await maybeSendAwayMessage(db, {
      accountId,
      configOwnerUserId,
      conversationId: conversation.id,
      contactId: contactRecord.id,
      awayMessageSentAt: conversation.awayMessageSentAt,
      text: numberSettings.awayMessageText,
    });
  }

  if (
    isFirstInboundMessage &&
    numberSettings.welcomeMode === 'message' &&
    numberSettings.welcomeMessageText
  ) {
    try {
      await engineSendText({
        accountId,
        userId: configOwnerUserId,
        conversationId: conversation.id,
        contactId: contactRecord.id,
        text: numberSettings.welcomeMessageText,
        db,
      });
    } catch (err) {
      console.error('[webhook] welcome message failed:', err);
    }
  }

  const welcomeFlowId =
    isFirstInboundMessage && numberSettings.welcomeMode === 'flow'
      ? numberSettings.welcomeFlowId
      : null;

  const languageChoice = parseLanguageReplyId(interactiveReplyId);
  const flowResult = languageChoice
    ? { consumed: false }
    : await dispatchInboundToFlows({
        accountId,
        userId: configOwnerUserId,
        contactId: contactRecord.id,
        conversationId: conversation.id,
        whatsappConfigId,
        welcomeFlowId,
        message: interactiveReplyId
          ? {
              kind: 'interactive_reply',
              reply_id: interactiveReplyId,
              reply_title: contentText ?? '',
              meta_message_id: message.id,
            }
          : {
              kind: 'text',
              text: contentText ?? message.text?.body ?? '',
              meta_message_id: message.id,
            },
        isFirstInboundMessage,
      });
  const flowConsumed = flowResult.consumed;

  const inboundText = contentText ?? message.text?.body ?? '';

  const automationConsumed =
    flowConsumed || languageChoice
      ? false
      : await resumeAwaitingReply({
          accountId,
          contactId: contactRecord.id,
          context: {
            message_text: inboundText,
            conversation_id: conversation.id,
            interactive_reply_id: interactiveReplyId ?? undefined,
          },
        });

  let languageConsumed = false;
  if (languageChoice) {
    languageConsumed = true;
    await applyLanguageChoice({
      accountId,
      configOwnerUserId,
      contactId: contactRecord.id,
      conversationId: conversation.id,
      language: languageChoice,
      inboundMessageId: message.id,
    });
  } else if (
    languagePickerEnabled &&
    !flowConsumed &&
    !automationConsumed &&
    !interactiveReplyId
  ) {
    languageConsumed = await maybeSendLanguagePicker({
      accountId,
      configOwnerUserId,
      contactId: contactRecord.id,
      conversationId: conversation.id,
      inboundText,
    });
  }
  const contentConsumed = flowConsumed || automationConsumed || languageConsumed;

  const automationTriggers: (
    | 'new_contact_created'
    | 'first_inbound_message'
    | 'new_message_received'
    | 'keyword_match'
    | 'interactive_reply'
  )[] = [];

  if (!contentConsumed) {
    automationTriggers.push('new_message_received', 'keyword_match');
    if (interactiveReplyId) {
      automationTriggers.push('interactive_reply');
    }
  }
  if (contactOutcome.wasCreated) {
    automationTriggers.unshift('new_contact_created');
  }
  if (isFirstInboundMessage) {
    automationTriggers.unshift('first_inbound_message');
  }

  for (const triggerType of automationTriggers) {
    await runAutomationsForTrigger({
      accountId,
      triggerType,
      contactId: contactRecord.id,
      whatsappConfigId,
      context: {
        message_text: inboundText,
        conversation_id: conversation.id,
        interactive_reply_id: interactiveReplyId ?? undefined,
      },
    }).catch((err) => console.error('[automations] dispatch failed:', err));
  }

  if (!contentConsumed && !interactiveReplyId && inboundText.trim()) {
    await dispatchInboundToAiReply({
      accountId,
      conversationId: conversation.id,
      contactId: contactRecord.id,
      configOwnerUserId,
      inboundMessageId: message.id,
    });
  }

  await dispatchWebhookEvent(db, accountId, 'message.received', {
    conversation_id: conversation.id,
    contact_id: contactRecord.id,
    whatsapp_message_id: message.id,
    content_type: contentType,
    text: contentText,
  });
}

async function parseMessageContent(
  message: WhatsAppMessage,
  accessToken: string,
  mirror: { accountId: string } | null,
): Promise<{
  contentText: string | null;
  mediaUrl: string | null;
  mediaType: string | null;
  interactiveReplyId: string | null;
  errorCode: number | null;
  errorTitle: string | null;
  errorDetails: string | null;
}> {
  const verifyAndBuildUrl = async (
    mediaId: string,
    fileName?: string | null,
  ): Promise<string | null> => {
    try {
      const info = await getMediaUrl({ mediaId, accessToken });

      if (mirror) {
        const mirrored = await mirrorInboundMedia({
          accountId: mirror.accountId,
          mediaId,
          downloadUrl: info.url,
          accessToken,
          mimeType: info.mimeType,
          fileSize: info.fileSize,
          fileName,
          messageTimestamp: message.timestamp,
        });
        if (mirrored) return mirrored;
      }

      return `/api/whatsapp/media/${mediaId}`;
    } catch (error) {
      console.error(
        `Failed to verify media ${mediaId} with Meta:`,
        error instanceof Error ? error.message : error,
      );
      return null;
    }
  };

  const empty = {
    contentText: null as string | null,
    mediaUrl: null as string | null,
    mediaType: null as string | null,
    interactiveReplyId: null as string | null,
    errorCode: null as number | null,
    errorTitle: null as string | null,
    errorDetails: null as string | null,
  };

  switch (message.type) {
    case 'text':
      return { ...empty, contentText: message.text?.body || null };

    case 'image':
      if (message.image?.id) {
        return {
          ...empty,
          contentText: message.image.caption || null,
          mediaUrl: await verifyAndBuildUrl(message.image.id),
          mediaType: message.image.mime_type,
        };
      }
      return empty;

    case 'video':
      if (message.video?.id) {
        return {
          ...empty,
          contentText: message.video.caption || null,
          mediaUrl: await verifyAndBuildUrl(message.video.id),
          mediaType: message.video.mime_type,
        };
      }
      return empty;

    case 'document':
      if (message.document?.id) {
        return {
          ...empty,
          contentText:
            message.document.caption || message.document.filename || null,
          mediaUrl: await verifyAndBuildUrl(
            message.document.id,
            message.document.filename,
          ),
          mediaType: message.document.mime_type,
        };
      }
      return empty;

    case 'audio':
      if (message.audio?.id) {
        return {
          ...empty,
          mediaUrl: await verifyAndBuildUrl(message.audio.id),
          mediaType: message.audio.mime_type,
        };
      }
      return empty;

    case 'sticker':
      if (message.sticker?.id) {
        return {
          ...empty,
          mediaUrl: await verifyAndBuildUrl(message.sticker.id),
          mediaType: message.sticker.mime_type,
        };
      }
      return empty;

    case 'location':
      if (message.location) {
        const loc = message.location;
        const locationText = [
          loc.name,
          loc.address,
          `${loc.latitude},${loc.longitude}`,
        ]
          .filter(Boolean)
          .join(' - ');
        return { ...empty, contentText: locationText };
      }
      return empty;

    case 'reaction':
      return { ...empty, contentText: message.reaction?.emoji || null };

    case 'interactive': {
      const reply =
        message.interactive?.button_reply ?? message.interactive?.list_reply;
      if (reply?.id) {
        return {
          ...empty,
          contentText: reply.title || reply.id,
          interactiveReplyId: reply.id,
        };
      }
      return { ...empty, contentText: '[Interactive reply]' };
    }

    case 'button': {
      const payload = message.button?.payload || null;
      const label = message.button?.text || null;
      return {
        ...empty,
        contentText: label || payload,
        interactiveReplyId: payload || label,
      };
    }

    default: {
      const reason = message.errors?.[0];
      const detail =
        reason?.error_data?.details || reason?.message || reason?.title;
      return {
        ...empty,
        contentText: detail
          ? `[Unsupported message type: ${message.type} — ${detail}]`
          : `[Unsupported message type: ${message.type}]`,
        errorCode: reason?.code ?? null,
        errorTitle: reason?.title ?? null,
        errorDetails: reason?.error_data?.details ?? reason?.message ?? null,
      };
    }
  }
}

interface ContactOutcome {
  contact: {
    id: string;
    phone: string;
    name: string | null;
    waUserId: string | null;
    waParentUserId: string | null;
    waUsername: string | null;
  };
  wasCreated: boolean;
}

async function findContactByWaUserId(
  db: Db,
  accountId: string,
  waUserId: string,
): Promise<ContactOutcome['contact'] | null> {
  try {
    const [row] = await db
      .select({
        id: contacts.id,
        phone: contacts.phone,
        name: contacts.name,
        waUserId: contacts.waUserId,
        waParentUserId: contacts.waParentUserId,
        waUsername: contacts.waUsername,
      })
      .from(contacts)
      .where(
        and(eq(contacts.accountId, accountId), eq(contacts.waUserId, waUserId)),
      )
      .limit(1);
    return row ?? null;
  } catch (error) {
    console.error(
      '[webhook] BSUID contact lookup failed:',
      error instanceof Error ? error.message : error,
    );
    return null;
  }
}

function contactIdentityPatch(
  existing: ContactOutcome['contact'],
  identity: WaIdentity,
): Partial<typeof contacts.$inferInsert> | null {
  const patch: Partial<typeof contacts.$inferInsert> = {};

  const name = identity.name || identity.waUsername;
  if (name && name !== existing.name) patch.name = name;

  if (identity.waUserId && identity.waUserId !== existing.waUserId) {
    patch.waUserId = identity.waUserId;
  }
  if (
    identity.waParentUserId &&
    identity.waParentUserId !== existing.waParentUserId
  ) {
    patch.waParentUserId = identity.waParentUserId;
  }
  if (identity.waUsername && identity.waUsername !== existing.waUsername) {
    patch.waUsername = identity.waUsername;
  }
  if (identity.phone && !normalizePhone(existing.phone ?? '')) {
    patch.phone = identity.phone;
  }

  return Object.keys(patch).length > 0 ? patch : null;
}

async function findOrCreateContact(
  db: Db,
  accountId: string,
  configOwnerUserId: string,
  identity: WaIdentity,
): Promise<ContactOutcome | null> {
  let existingContact: ContactOutcome['contact'] | null = identity.waUserId
    ? await findContactByWaUserId(db, accountId, identity.waUserId)
    : null;

  if (!existingContact && identity.phone) {
    const found = await findExistingContact(db, accountId, identity.phone);
    if (found) {
      existingContact = {
        id: found.id,
        phone: found.phone,
        name: (found.name as string | null | undefined) ?? null,
        waUserId: (found.wa_user_id as string | null | undefined) ?? null,
        waParentUserId:
          (found.wa_parent_user_id as string | null | undefined) ?? null,
        waUsername: (found.wa_username as string | null | undefined) ?? null,
      };
    }
  }

  if (existingContact) {
    const patch = contactIdentityPatch(existingContact, identity);
    if (patch) {
      try {
        const [updated] = await db
          .update(contacts)
          .set({ ...patch, updatedAt: new Date() })
          .where(
            and(
              eq(contacts.id, existingContact.id),
              eq(contacts.accountId, accountId),
            ),
          )
          .returning({
            id: contacts.id,
            phone: contacts.phone,
            name: contacts.name,
            waUserId: contacts.waUserId,
            waParentUserId: contacts.waParentUserId,
            waUsername: contacts.waUsername,
          });
        if (updated) existingContact = updated;
      } catch (updateError) {
        console.error(
          '[webhook] contact identity backfill failed:',
          updateError instanceof Error ? updateError.message : updateError,
        );
      }
    }
    return { contact: existingContact, wasCreated: false };
  }

  try {
    const [newContact] = await db
      .insert(contacts)
      .values({
        accountId,
        userId: configOwnerUserId,
        phone: identity.phone,
        name: identityDisplayName(identity),
        waUserId: identity.waUserId,
        waParentUserId: identity.waParentUserId,
        waUsername: identity.waUsername,
      })
      .returning({
        id: contacts.id,
        phone: contacts.phone,
        name: contacts.name,
        waUserId: contacts.waUserId,
        waParentUserId: contacts.waParentUserId,
        waUsername: contacts.waUsername,
      });

    if (!newContact) return null;
    return { contact: newContact, wasCreated: true };
  } catch (createError) {
    if (isUniqueViolation(createError)) {
      const raced = identity.waUserId
        ? await findContactByWaUserId(db, accountId, identity.waUserId)
        : null;
      if (raced) return { contact: raced, wasCreated: false };
      if (identity.phone) {
        const racedByPhone = await findExistingContact(
          db,
          accountId,
          identity.phone,
        );
        if (racedByPhone) {
          return {
            contact: {
              id: racedByPhone.id,
              phone: racedByPhone.phone,
              name: (racedByPhone.name as string | null | undefined) ?? null,
              waUserId:
                (racedByPhone.wa_user_id as string | null | undefined) ?? null,
              waParentUserId:
                (racedByPhone.wa_parent_user_id as string | null | undefined) ??
                null,
              waUsername:
                (racedByPhone.wa_username as string | null | undefined) ?? null,
            },
            wasCreated: false,
          };
        }
      }
    }
    console.error('Error creating contact:', createError);
    return null;
  }
}

async function findOrCreateConversation(
  db: Db,
  accountId: string,
  configOwnerUserId: string,
  contactId: string,
  whatsappConfigId: string | null,
): Promise<{
  conversation: typeof conversations.$inferSelect;
  created: boolean;
} | null> {
  const findExisting = async () => {
    const conds = [
      eq(conversations.accountId, accountId),
      eq(conversations.contactId, contactId),
    ];
    if (whatsappConfigId) {
      conds.push(eq(conversations.whatsappConfigId, whatsappConfigId));
    }
    const rows = await db
      .select()
      .from(conversations)
      .where(and(...conds))
      .orderBy(asc(conversations.createdAt))
      .limit(1);
    return rows[0] ?? null;
  };

  try {
    const existing = await findExisting();
    if (existing) {
      return { conversation: existing, created: false };
    }
  } catch (findError) {
    console.error('Error finding conversation:', findError);
    return null;
  }

  try {
    const [newConv] = await db
      .insert(conversations)
      .values({
        accountId,
        userId: configOwnerUserId,
        contactId,
        whatsappConfigId: whatsappConfigId ?? null,
      })
      .returning();

    if (!newConv) return null;
    return { conversation: newConv, created: true };
  } catch (createError) {
    if (isUniqueViolation(createError)) {
      const raced = await findExisting();
      if (raced) return { conversation: raced, created: false };
    }
    console.error('Error creating conversation:', createError);
    return null;
  }
}

async function runInboundAutoAssign(
  db: Db,
  args: {
    accountId: string;
    whatsappConfigId: string;
    conversationId: string;
    settings: NumberSettings;
  },
): Promise<void> {
  try {
    const [grants, admins] = await Promise.all([
      listGrantsForNumber(db, args.accountId, args.whatsappConfigId),
      db
        .select({ userId: profiles.userId })
        .from(profiles)
        .where(
          and(
            eq(profiles.accountId, args.accountId),
            inArray(profiles.accountRole, ['owner', 'admin']),
          ),
        ),
    ]);
    const granteeIds = grants
      .filter((g) => g.role === 'agent' || g.role === 'manager')
      .map((g) => g.userId);
    const adminIds = admins.map((a) => a.userId);
    const allowedSet = new Set([...granteeIds, ...adminIds]);

    const configured = args.settings.autoAssignEligibleUserIds;
    const eligible =
      configured.length > 0
        ? configured.filter((id) => allowedSet.has(id))
        : granteeIds.length > 0
          ? [...granteeIds].sort()
          : [...adminIds].sort();
    if (eligible.length === 0) return;

    let picked: string | null = null;
    if (args.settings.autoAssignMode === 'round_robin') {
      picked = pickRoundRobin(eligible, args.settings.autoAssignCursor);
      if (picked) {
        await db
          .update(whatsappNumberSettings)
          .set({ autoAssignCursor: picked, updatedAt: new Date() })
          .where(
            eq(whatsappNumberSettings.whatsappConfigId, args.whatsappConfigId),
          );
      }
    } else if (args.settings.autoAssignMode === 'least_busy') {
      const loadRows = await db
        .select({
          userId: conversations.assignedAgentId,
          open: sql<number>`count(*)::int`,
        })
        .from(conversations)
        .where(
          and(
            eq(conversations.accountId, args.accountId),
            eq(conversations.whatsappConfigId, args.whatsappConfigId),
            ne(conversations.status, 'closed'),
            inArray(conversations.assignedAgentId, eligible),
          ),
        )
        .groupBy(conversations.assignedAgentId);
      const countMap = new Map(
        loadRows
          .filter((r): r is { userId: string; open: number } => Boolean(r.userId))
          .map((r) => [r.userId, r.open]),
      );
      picked = pickLeastBusy(
        eligible.map((userId) => ({ userId, open: countMap.get(userId) ?? 0 })),
      );
    }

    if (picked) {
      await assignConversation(db, {
        accountId: args.accountId,
        conversationId: args.conversationId,
        assigneeUserId: picked,
        actorUserId: null,
      });
    }
  } catch (err) {
    console.error('[webhook] auto-assign failed:', err);
  }
}

const AWAY_THROTTLE_MS = 12 * 60 * 60 * 1000;

async function maybeSendAwayMessage(
  db: Db,
  args: {
    accountId: string;
    configOwnerUserId: string;
    conversationId: string;
    contactId: string;
    awayMessageSentAt: Date | null | undefined;
    text: string;
  },
): Promise<void> {
  try {
    const lastAway = args.awayMessageSentAt?.getTime() ?? 0;
    if (lastAway && Date.now() - lastAway < AWAY_THROTTLE_MS) return;

    await engineSendText({
      accountId: args.accountId,
      userId: args.configOwnerUserId,
      conversationId: args.conversationId,
      contactId: args.contactId,
      text: args.text,
      db,
    });
    await db
      .update(conversations)
      .set({ awayMessageSentAt: new Date() })
      .where(
        and(
          eq(conversations.id, args.conversationId),
          eq(conversations.accountId, args.accountId),
        ),
      );
  } catch (err) {
    console.error('[webhook] away message failed:', err);
  }
}
