import { and, eq } from 'drizzle-orm';
import type { Db } from '@/db';
import {
  contacts,
  conversations,
  flowRuns,
  messages,
  whatsappConfig,
} from '@/db/schema';
import {
  serializeContact,
  serializeConversation,
  serializeMessage,
} from '@/db/serializers';
import { publishRealtimeEvent } from '@/lib/realtime/publish';
import { runInBackground } from '@/lib/runtime-context';
import {
  sendTextMessage,
  sendTemplateMessage,
  sendMediaMessage,
  sendInteractiveButtons,
  sendInteractiveList,
  type MediaKind,
} from '@/lib/whatsapp/meta-api';
import {
  validateInteractivePayload,
  interactivePayloadPreviewText,
  type InteractiveMessagePayload,
} from '@/lib/whatsapp/interactive';
import { decrypt, encrypt, isLegacyFormat } from '@/lib/whatsapp/encryption';
import { resolveWhatsAppConfig } from '@/lib/whatsapp/config-lookup';
import {
  phoneVariants,
  isRecipientNotAllowedError,
} from '@/lib/whatsapp/phone-utils';
import { resolveContactSendTarget } from '@/lib/whatsapp/wa-identity';
import { applyPendingMessageStatuses } from '@/lib/whatsapp/message-status-sync';
import type { MessageTemplate } from '@/types';
import {
  resolveTemplateRow,
  templateBodyParams,
  templateContentText,
  templateHeaderMediaUrl,
} from '@/lib/whatsapp/template-body';

export const MEDIA_KINDS = ['image', 'video', 'document', 'audio'] as const;
export const VALID_MESSAGE_TYPES = [
  'text',
  'template',
  'interactive',
  ...MEDIA_KINDS,
] as const;

export class SendMessageError extends Error {
  readonly code: string;
  readonly status: number;
  constructor(code: string, message: string, status: number) {
    super(message);
    this.name = 'SendMessageError';
    this.code = code;
    this.status = status;
  }
}

export interface SendMessageParams {
  conversationId: string;
  messageType: string;
  contentText?: string | null;
  mediaUrl?: string | null;
  filename?: string | null;
  templateName?: string | null;
  templateLanguage?: string | null;
  templateParams?: string[];
  templateMessageParams?: unknown;
  interactivePayload?: InteractiveMessagePayload | null;
  replyToMessageId?: string | null;
  senderId?: string | null;
}

export interface SendMessageResult {
  messageId: string;
  whatsappMessageId: string;
}

export function validateSendMessageParams(params: {
  messageType: string;
  contentText?: string | null;
  mediaUrl?: string | null;
  templateName?: string | null;
  interactivePayload?: InteractiveMessagePayload | null;
}): void {
  const { messageType, contentText, mediaUrl, templateName, interactivePayload } =
    params;

  if (!messageType) {
    throw new SendMessageError('bad_request', 'message_type is required', 400);
  }

  const isMediaKind = (MEDIA_KINDS as readonly string[]).includes(messageType);

  if (!(VALID_MESSAGE_TYPES as readonly string[]).includes(messageType)) {
    throw new SendMessageError(
      'bad_request',
      `Unsupported message_type "${messageType}"`,
      400,
    );
  }

  if (messageType === 'text' && !contentText) {
    throw new SendMessageError(
      'bad_request',
      'content_text is required for text messages',
      400,
    );
  }

  if (messageType === 'template' && !templateName) {
    throw new SendMessageError(
      'bad_request',
      'template_name is required for template messages',
      400,
    );
  }

  if (messageType === 'interactive') {
    const result = validateInteractivePayload(interactivePayload);
    if (!result.ok) {
      throw new SendMessageError('bad_request', result.error, 400);
    }
  }

  if (isMediaKind && !mediaUrl) {
    throw new SendMessageError(
      'bad_request',
      `media_url is required for ${messageType} messages`,
      400,
    );
  }

  if (
    isMediaKind &&
    messageType !== 'audio' &&
    typeof contentText === 'string' &&
    contentText.length > 1024
  ) {
    throw new SendMessageError(
      'bad_request',
      'Caption exceeds the 1024-character limit',
      400,
    );
  }
}

export async function sendMessageToConversation(
  db: Db,
  accountId: string,
  params: SendMessageParams,
): Promise<SendMessageResult> {
  const {
    conversationId,
    messageType,
    contentText,
    mediaUrl,
    filename,
    templateName,
    templateLanguage,
    senderId,
    templateParams,
    templateMessageParams,
    interactivePayload,
    replyToMessageId,
  } = params;

  if (!conversationId) {
    throw new SendMessageError(
      'bad_request',
      'conversation_id is required',
      400,
    );
  }

  validateSendMessageParams({
    messageType,
    contentText,
    mediaUrl,
    templateName,
    interactivePayload,
  });

  const isMediaKind = (MEDIA_KINDS as readonly string[]).includes(messageType);

  const [row] = await db
    .select({
      conversation: conversations,
      contact: contacts,
    })
    .from(conversations)
    .innerJoin(contacts, eq(conversations.contactId, contacts.id))
    .where(
      and(
        eq(conversations.id, conversationId),
        eq(conversations.accountId, accountId),
      ),
    )
    .limit(1);

  if (!row) {
    throw new SendMessageError('not_found', 'Conversation not found', 404);
  }

  const conversation = row.conversation;
  const contactRow = row.contact;
  const serializedContact = serializeContact(contactRow);

  const resolvedTarget = resolveContactSendTarget(serializedContact);
  if (!resolvedTarget) {
    throw new SendMessageError(
      'bad_request',
      serializedContact.phone
        ? 'Invalid phone number format'
        : 'Contact has no phone number or WhatsApp user ID',
      400,
    );
  }
  const sendTarget = resolvedTarget.target;
  const hasValidPhone = resolvedTarget.isPhone;
  const sanitizedPhone = hasValidPhone ? sendTarget : '';

  const { config, error: configError } = await resolveWhatsAppConfig(
    db,
    accountId,
    { configId: conversation.whatsappConfigId },
  );

  if (configError || !config) {
    throw new SendMessageError(
      'whatsapp_not_configured',
      'WhatsApp not configured. Please set up your WhatsApp integration first.',
      400,
    );
  }

  const accessToken = decrypt(config.access_token);

  if (isLegacyFormat(config.access_token) && config.id) {
    const cfgId = config.id;
    runInBackground(async () => {
      try {
        await db
          .update(whatsappConfig)
          .set({ accessToken: encrypt(accessToken) })
          .where(
            and(
              eq(whatsappConfig.id, cfgId),
              eq(whatsappConfig.accountId, accountId),
            ),
          );
      } catch (err) {
        console.warn(
          '[send-message] access_token GCM upgrade failed:',
          err instanceof Error ? err.message : err,
        );
      }
    });
  }

  let contextMessageId: string | undefined;
  if (replyToMessageId) {
    const [parent] = await db
      .select({
        messageId: messages.messageId,
        conversationId: messages.conversationId,
      })
      .from(messages)
      .where(
        and(
          eq(messages.id, replyToMessageId),
          eq(messages.conversationId, conversationId),
        ),
      )
      .limit(1);

    if (!parent) {
      throw new SendMessageError(
        'bad_request',
        'reply_to_message_id not found in this conversation',
        400,
      );
    }
    if (!parent.messageId) {
      console.warn(
        '[send-message] reply target has no Meta message_id; sending without context',
      );
    } else {
      contextMessageId = parent.messageId;
    }
  }

  let templateRow: MessageTemplate | null = null;
  let sendLanguage = templateLanguage || 'en_US';
  if (messageType === 'template' && templateName) {
    const resolved = await resolveTemplateRow(
      db,
      accountId,
      templateName,
      templateLanguage,
      config.waba_id ?? null,
    );
    if (resolved.malformed) {
      throw new SendMessageError(
        'template_malformed',
        'Template row is malformed locally — run "Sync from Meta" in Settings to repair it.',
        500,
      );
    }
    templateRow = resolved.row;
    sendLanguage = resolved.language;
  }

  const attempt = async (phone: string): Promise<string> => {
    if (messageType === 'template') {
      const result = await sendTemplateMessage({
        phoneNumberId: config.phone_number_id,
        accessToken,
        to: phone,
        templateName: templateName!,
        language: sendLanguage,
        template: templateRow ?? undefined,
        messageParams: templateMessageParams ?? undefined,
        params: templateParams || [],
        contextMessageId,
      });
      return result.messageId;
    }
    if (isMediaKind) {
      const result = await sendMediaMessage({
        phoneNumberId: config.phone_number_id,
        accessToken,
        to: phone,
        kind: messageType as MediaKind,
        link: mediaUrl!,
        caption: contentText || undefined,
        filename: filename || undefined,
        contextMessageId,
      });
      return result.messageId;
    }
    if (messageType === 'interactive') {
      const p = interactivePayload!;
      if (p.kind === 'buttons') {
        const result = await sendInteractiveButtons({
          phoneNumberId: config.phone_number_id,
          accessToken,
          to: phone,
          bodyText: p.body,
          headerText: p.header || undefined,
          footerText: p.footer || undefined,
          buttons: p.buttons,
          contextMessageId,
        });
        return result.messageId;
      }
      const result = await sendInteractiveList({
        phoneNumberId: config.phone_number_id,
        accessToken,
        to: phone,
        bodyText: p.body,
        buttonLabel: p.button_label,
        headerText: p.header || undefined,
        footerText: p.footer || undefined,
        sections: p.sections,
        contextMessageId,
      });
      return result.messageId;
    }
    const result = await sendTextMessage({
      phoneNumberId: config.phone_number_id,
      accessToken,
      to: phone,
      text: contentText!,
      contextMessageId,
    });
    return result.messageId;
  };

  let waMessageId = '';
  let workingPhone = sendTarget;
  try {
    const variants = hasValidPhone ? phoneVariants(sanitizedPhone) : [sendTarget];
    let lastError: unknown = null;

    for (const variant of variants) {
      try {
        waMessageId = await attempt(variant);
        workingPhone = variant;
        lastError = null;
        break;
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        if (!isRecipientNotAllowedError(message)) {
          throw err;
        }
        lastError = err;
        console.warn(
          `[send-message] variant "${variant}" rejected by Meta, trying next…`,
        );
      }
    }

    if (lastError) throw lastError;
  } catch (err) {
    const message =
      err instanceof Error ? err.message : 'Unknown Meta API error';
    console.error('[send-message] Meta send failed for all variants:', message);
    throw new SendMessageError('meta_error', `Meta API error: ${message}`, 502);
  }

  if (hasValidPhone && workingPhone !== sanitizedPhone) {
    console.log(
      `[send-message] Auto-corrected contact phone: ${sanitizedPhone} → ${workingPhone}`,
    );
    await db
      .update(contacts)
      .set({ phone: workingPhone, updatedAt: new Date() })
      .where(
        and(eq(contacts.id, contactRow.id), eq(contacts.accountId, accountId)),
      );
  }

  const persistedText =
    messageType === 'interactive'
      ? interactivePayload!.body
      : messageType === 'template'
        ? templateContentText(
            templateRow,
            templateBodyParams(templateParams, templateMessageParams),
            contentText,
          )
        : (contentText ?? null);

  let messageRecord: typeof messages.$inferSelect;
  try {
    const [inserted] = await db
      .insert(messages)
      .values({
        conversationId,
        senderType: 'agent',
        senderId: senderId ?? null,
        contentType: messageType,
        contentText: persistedText,
        mediaUrl:
          messageType === 'template'
            ? templateHeaderMediaUrl(templateRow, templateMessageParams)
            : mediaUrl || null,
        templateName: templateName || null,
        interactivePayload:
          messageType === 'interactive' ? interactivePayload : null,
        messageId: waMessageId,
        status: 'sent',
        replyToMessageId: replyToMessageId || null,
      })
      .returning();
    if (!inserted) {
      throw new Error('Insert returned no row');
    }
    messageRecord = inserted;
  } catch (msgErr) {
    const msg = msgErr instanceof Error ? msgErr.message : String(msgErr);
    console.error('[send-message] error inserting sent message:', msgErr);
    throw new SendMessageError(
      'db_error',
      `Message sent to Meta but failed to save to DB: ${msg}`,
      500,
    );
  }

  publishRealtimeEvent(accountId, {
    table: 'messages',
    eventType: 'INSERT',
    new: serializeMessage(messageRecord),
    old: {},
  });

  await applyPendingMessageStatuses(db, accountId, waMessageId);

  const lastMessageText =
    messageType === 'interactive'
      ? interactivePayloadPreviewText(interactivePayload!)
      : persistedText || `[${messageType}]`;

  const now = new Date();
  const [updatedConv] = await db
    .update(conversations)
    .set({
      lastMessageText,
      lastMessageAt: now,
      updatedAt: now,
    })
    .where(
      and(
        eq(conversations.id, conversationId),
        eq(conversations.accountId, accountId),
      ),
    )
    .returning();

  if (updatedConv) {
    publishRealtimeEvent(accountId, {
      table: 'conversations',
      eventType: 'UPDATE',
      new: serializeConversation(updatedConv),
      old: { id: updatedConv.id },
    });
  }

  try {
    await db
      .update(flowRuns)
      .set({
        status: 'paused_by_agent',
        endedAt: new Date(),
        endReason: 'agent_replied',
      })
      .where(
        and(
          eq(flowRuns.accountId, accountId),
          eq(flowRuns.conversationId, conversationId),
          eq(flowRuns.status, 'active'),
        ),
      );
  } catch (err) {
    console.error(
      '[flows] pause-on-agent-send failed:',
      err instanceof Error ? err.message : err,
    );
  }

  return { messageId: messageRecord.id, whatsappMessageId: waMessageId };
}
