import { and, eq } from "drizzle-orm";
import { getDb, type Db } from "@/db";
import {
  contacts,
  conversations,
  messages,
  whatsappConfig,
} from "@/db/schema";
import { serializeMessage, serializeWhatsappConfig } from "@/db/serializers";
import { serializeConversationRealtime } from "@/db/services/conversations";
import {
  sendInteractiveButtons,
  sendInteractiveList,
  sendMediaMessage,
  sendTextMessage,
  type InteractiveButton,
  type InteractiveListSection,
  type MediaKind,
} from "@/lib/whatsapp/meta-api";
import type { InteractiveMessagePayload } from "@/lib/whatsapp/interactive";
import { decrypt } from "@/lib/whatsapp/encryption";
import { sortWhatsAppConfigs } from "@/lib/whatsapp/config-lookup";
import {
  phoneVariants,
  isRecipientNotAllowedError,
} from "@/lib/whatsapp/phone-utils";
import { resolveContactSendTarget } from "@/lib/whatsapp/wa-identity";
import { getT } from "@/lib/i18n/translate";
import { publishRealtimeEvent } from "@/lib/realtime/publish";

const t = getT("LibErrors");

/**
 * Resolve the account's Meta sending credentials: the phone number id
 * plus the DECRYPTED access token from `whatsapp_config`.
 */
export async function loadAccountMetaCredentials(
  db: Db,
  accountId: string,
  whatsappConfigId?: string | null,
): Promise<{ phoneNumberId: string; accessToken: string }> {
  const rows = await db
    .select()
    .from(whatsappConfig)
    .where(eq(whatsappConfig.accountId, accountId));

  const sorted = sortWhatsAppConfigs(rows.map(serializeWhatsappConfig));
  const match = whatsappConfigId
    ? (sorted.find((c) => c.id === whatsappConfigId) ?? sorted[0])
    : sorted[0];

  if (!match) {
    throw new Error(t("send.notConfigured"));
  }
  return {
    phoneNumberId: match.phone_number_id,
    accessToken: decrypt(match.access_token),
  };
}

interface SendTextEngineArgs {
  accountId: string;
  userId: string;
  conversationId: string;
  contactId: string;
  text: string;
  aiGenerated?: boolean;
  db?: Db;
}

export async function engineSendText(
  args: SendTextEngineArgs,
): Promise<{ whatsapp_message_id: string }> {
  const db = args.db ?? getDb();

  const { contact, conv, sendTarget } = await loadSendContext(
    db,
    args.accountId,
    args.contactId,
    args.conversationId,
  );
  const { phoneNumberId, accessToken } = await loadAccountMetaCredentials(
    db,
    args.accountId,
    conv.whatsappConfigId,
  );

  const { waMessageId } = await sendWithPhoneVariants({
    db,
    contactId: contact.id,
    sendTarget,
    attempt: async (phone) => {
      const r = await sendTextMessage({
        phoneNumberId,
        accessToken,
        to: phone,
        text: args.text,
      });
      return r.messageId;
    },
  });

  await persistBotMessageAndUpdateConversation({
    db,
    accountId: args.accountId,
    conversationId: args.conversationId,
    contentType: "text",
    contentText: args.text,
    previewText: args.text,
    waMessageId,
    aiGenerated: args.aiGenerated ?? false,
  });

  return { whatsapp_message_id: waMessageId };
}

interface SendMediaEngineArgs {
  accountId: string;
  userId: string;
  conversationId: string;
  contactId: string;
  kind: MediaKind;
  link: string;
  caption?: string;
  filename?: string;
  db?: Db;
}

export async function engineSendMedia(
  args: SendMediaEngineArgs,
): Promise<{ whatsapp_message_id: string }> {
  const db = args.db ?? getDb();

  const { contact, conv, sendTarget } = await loadSendContext(
    db,
    args.accountId,
    args.contactId,
    args.conversationId,
  );
  const { phoneNumberId, accessToken } = await loadAccountMetaCredentials(
    db,
    args.accountId,
    conv.whatsappConfigId,
  );

  const { waMessageId } = await sendWithPhoneVariants({
    db,
    contactId: contact.id,
    sendTarget,
    attempt: async (phone) => {
      const r = await sendMediaMessage({
        phoneNumberId,
        accessToken,
        to: phone,
        kind: args.kind,
        link: args.link,
        caption: args.caption,
        filename: args.filename,
      });
      return r.messageId;
    },
  });

  const preview = args.caption?.trim() || `[${args.kind}]`;
  await persistBotMessageAndUpdateConversation({
    db,
    accountId: args.accountId,
    conversationId: args.conversationId,
    contentType: args.kind,
    contentText: args.caption ?? null,
    previewText: preview,
    waMessageId,
  });

  return { whatsapp_message_id: waMessageId };
}

interface SendInteractiveButtonsEngineArgs {
  accountId: string;
  userId: string;
  conversationId: string;
  contactId: string;
  bodyText: string;
  buttons: InteractiveButton[];
  headerText?: string;
  footerText?: string;
  db?: Db;
}

interface SendInteractiveListEngineArgs {
  accountId: string;
  userId: string;
  conversationId: string;
  contactId: string;
  bodyText: string;
  buttonLabel: string;
  sections: InteractiveListSection[];
  headerText?: string;
  footerText?: string;
  db?: Db;
}

export async function engineSendInteractiveButtons(
  args: SendInteractiveButtonsEngineArgs,
): Promise<{ whatsapp_message_id: string }> {
  return sendInteractiveViaMeta({ ...args, kind: "buttons" });
}

export async function engineSendInteractiveList(
  args: SendInteractiveListEngineArgs,
): Promise<{ whatsapp_message_id: string }> {
  return sendInteractiveViaMeta({ ...args, kind: "list" });
}

type SendInteractiveInput =
  | (SendInteractiveButtonsEngineArgs & { kind: "buttons" })
  | (SendInteractiveListEngineArgs & { kind: "list" });

async function sendInteractiveViaMeta(
  input: SendInteractiveInput,
): Promise<{ whatsapp_message_id: string }> {
  const db = input.db ?? getDb();

  const { contact, conv, sendTarget } = await loadSendContext(
    db,
    input.accountId,
    input.contactId,
    input.conversationId,
  );
  const { phoneNumberId, accessToken } = await loadAccountMetaCredentials(
    db,
    input.accountId,
    conv.whatsappConfigId,
  );

  const { waMessageId } = await sendWithPhoneVariants({
    db,
    contactId: contact.id,
    sendTarget,
    attempt: async (phone) => {
      if (input.kind === "buttons") {
        const r = await sendInteractiveButtons({
          phoneNumberId,
          accessToken,
          to: phone,
          bodyText: input.bodyText,
          buttons: input.buttons,
          headerText: input.headerText,
          footerText: input.footerText,
        });
        return r.messageId;
      }
      const r = await sendInteractiveList({
        phoneNumberId,
        accessToken,
        to: phone,
        bodyText: input.bodyText,
        buttonLabel: input.buttonLabel,
        sections: input.sections,
        headerText: input.headerText,
        footerText: input.footerText,
      });
      return r.messageId;
    },
  });

  const interactivePayload: InteractiveMessagePayload =
    input.kind === "buttons"
      ? {
          kind: "buttons",
          body: input.bodyText,
          header: input.headerText,
          footer: input.footerText,
          buttons: input.buttons,
        }
      : {
          kind: "list",
          body: input.bodyText,
          header: input.headerText,
          footer: input.footerText,
          button_label: input.buttonLabel,
          sections: input.sections,
        };

  await persistBotMessageAndUpdateConversation({
    db,
    accountId: input.accountId,
    conversationId: input.conversationId,
    contentType: "interactive",
    contentText: input.bodyText,
    previewText: input.bodyText,
    interactivePayload,
    waMessageId,
  });

  return { whatsapp_message_id: waMessageId };
}

export async function loadSendContext(
  db: Db,
  accountId: string,
  contactId: string,
  conversationId: string,
) {
  const [contact] = await db
    .select({
      id: contacts.id,
      phone: contacts.phone,
      waUserId: contacts.waUserId,
    })
    .from(contacts)
    .where(and(eq(contacts.id, contactId), eq(contacts.accountId, accountId)))
    .limit(1);

  if (!contact) {
    throw new Error(t("send.contactNotFound"));
  }

  const [conv] = await db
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

  if (!conv) {
    throw new Error(t("send.conversationNotFound"));
  }

  const sendTarget = resolveContactSendTarget({
    phone: contact.phone,
    wa_user_id: contact.waUserId,
  });
  if (!sendTarget) {
    throw new Error(
      t("send.noWhatsAppAddress", { phone: contact.phone || t("send.none") }),
    );
  }

  return { contact, conv, sendTarget };
}

export async function sendWithPhoneVariants(args: {
  db: Db;
  contactId: string;
  sendTarget: { target: string; isPhone: boolean };
  attempt: (phone: string) => Promise<string>;
}): Promise<{ waMessageId: string; workingPhone: string }> {
  const sanitized = args.sendTarget.target;
  const variants = args.sendTarget.isPhone
    ? phoneVariants(sanitized)
    : [sanitized];
  let workingPhone = sanitized;
  let waMessageId = "";
  let lastError: unknown = null;

  for (const v of variants) {
    try {
      waMessageId = await args.attempt(v);
      workingPhone = v;
      lastError = null;
      break;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (!isRecipientNotAllowedError(msg)) throw err;
      lastError = err;
    }
  }
  if (lastError) throw lastError;

  if (args.sendTarget.isPhone && workingPhone !== sanitized) {
    await args.db
      .update(contacts)
      .set({ phone: workingPhone })
      .where(eq(contacts.id, args.contactId));
  }

  return { waMessageId, workingPhone };
}

export async function persistBotMessageAndUpdateConversation(args: {
  db: Db;
  accountId: string;
  conversationId: string;
  contentType: string;
  contentText: string | null;
  previewText: string;
  waMessageId: string;
  mediaUrl?: string | null;
  templateName?: string | null;
  interactivePayload?: InteractiveMessagePayload | null;
  aiGenerated?: boolean;
}): Promise<void> {
  let insertedMsg;
  try {
    const [row] = await args.db
      .insert(messages)
      .values({
        conversationId: args.conversationId,
        senderType: "bot",
        contentType: args.contentType,
        contentText: args.contentText,
        mediaUrl: args.mediaUrl ?? null,
        templateName: args.templateName ?? null,
        interactivePayload: args.interactivePayload ?? null,
        messageId: args.waMessageId,
        status: "sent",
        aiGenerated: args.aiGenerated ?? false,
      })
      .returning();
    insertedMsg = row;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new Error(t("send.dbInsertFailed", { message: msg }));
  }

  if (insertedMsg) {
    publishRealtimeEvent(args.accountId, {
      table: "messages",
      eventType: "INSERT",
      new: serializeMessage(insertedMsg),
      old: {},
    });
  }

  const now = new Date();
  const [updatedConv] = await args.db
    .update(conversations)
    .set({
      lastMessageText: args.previewText,
      lastMessageAt: now,
      updatedAt: now,
    })
    .where(
      and(
        eq(conversations.id, args.conversationId),
        eq(conversations.accountId, args.accountId),
      ),
    )
    .returning();

  if (updatedConv) {
    publishRealtimeEvent(args.accountId, {
      table: "conversations",
      eventType: "UPDATE",
      new: serializeConversationRealtime(updatedConv),
      old: { id: updatedConv.id },
    });
  }
}
