import { and, eq } from "drizzle-orm";
import { getDb, type Db } from "@/db";
import { messageTemplates, whatsappConfig } from "@/db/schema";
import { serializeTemplate, serializeWhatsappConfig } from "@/db/serializers";
import { sendTextMessage, sendTemplateMessage } from "@/lib/whatsapp/meta-api";
import type { InteractiveMessagePayload } from "@/lib/whatsapp/interactive";
import {
  engineSendInteractiveButtons,
  engineSendInteractiveList,
  loadSendContext,
  persistBotMessageAndUpdateConversation,
  sendWithPhoneVariants,
} from "@/lib/flows/meta-send";
import { decrypt } from "@/lib/whatsapp/encryption";
import { sortWhatsAppConfigs } from "@/lib/whatsapp/config-lookup";
import { isMessageTemplate } from "@/lib/whatsapp/template-row-guard";
import {
  templateContentText,
  templateHeaderMediaUrl,
} from "@/lib/whatsapp/template-body";
import { getT } from "@/lib/i18n/translate";
import type { MessageTemplate } from "@/types";

const t = getT("LibErrors");

interface SendTextArgs {
  accountId: string;
  userId: string;
  conversationId: string;
  contactId: string;
  text: string;
  db?: Db;
}

interface SendTemplateArgs {
  accountId: string;
  userId: string;
  conversationId: string;
  contactId: string;
  templateName: string;
  language?: string;
  params?: string[];
  db?: Db;
}

export async function engineSendText(
  args: SendTextArgs,
): Promise<{ whatsapp_message_id: string }> {
  return sendViaMeta({ ...args, kind: "text" });
}

export async function engineSendTemplate(
  args: SendTemplateArgs,
): Promise<{ whatsapp_message_id: string }> {
  return sendViaMeta({ ...args, kind: "template" });
}

interface SendInteractiveArgs {
  accountId: string;
  userId: string;
  conversationId: string;
  contactId: string;
  payload: InteractiveMessagePayload;
  db?: Db;
}

export async function engineSendInteractive(
  args: SendInteractiveArgs,
): Promise<{ whatsapp_message_id: string }> {
  const { payload, accountId, userId, conversationId, contactId, db } = args;
  const common = { accountId, userId, conversationId, contactId, db };
  if (payload.kind === "buttons") {
    return engineSendInteractiveButtons({
      ...common,
      bodyText: payload.body,
      headerText: payload.header,
      footerText: payload.footer,
      buttons: payload.buttons,
    });
  }
  return engineSendInteractiveList({
    ...common,
    bodyText: payload.body,
    buttonLabel: payload.button_label,
    headerText: payload.header,
    footerText: payload.footer,
    sections: payload.sections,
  });
}

type SendInput =
  | (SendTextArgs & { kind: "text" })
  | (SendTemplateArgs & { kind: "template" });

function baseLanguage(language: string): string {
  return language.toLowerCase().split(/[_-]/)[0];
}

async function resolveTemplateRowDb(
  db: Db,
  accountId: string,
  templateName: string,
  requestedLanguage?: string | null,
  wabaId?: string | null,
): Promise<MessageTemplate | null> {
  const rows = await db
    .select()
    .from(messageTemplates)
    .where(
      and(
        eq(messageTemplates.accountId, accountId),
        eq(messageTemplates.name, templateName),
      ),
    );

  const serialized = rows
    .map(serializeTemplate)
    .sort((a, b) => (a.language ?? "").localeCompare(b.language ?? ""));

  const filtered = wabaId
    ? (() => {
        const exactWaba = serialized.filter((r) => r.waba_id === wabaId);
        return exactWaba.length > 0
          ? exactWaba
          : serialized.filter((r) => !r.waba_id);
      })()
    : serialized;

  if (filtered.length === 0) return null;

  const chosen = requestedLanguage
    ? filtered.find(
        (r) => r.language?.toLowerCase() === requestedLanguage.toLowerCase(),
      ) ??
      filtered.find(
        (r) =>
          r.language &&
          baseLanguage(r.language) === baseLanguage(requestedLanguage),
      )
    : filtered.find((r) => r.language === "en_US") ??
      filtered.find((r) => r.language === "en") ??
      filtered[0];

  if (!chosen || !isMessageTemplate(chosen)) return null;
  return chosen;
}

async function sendViaMeta(
  input: SendInput,
): Promise<{ whatsapp_message_id: string }> {
  const db = input.db ?? getDb();

  const { contact, conv, sendTarget } = await loadSendContext(
    db,
    input.accountId,
    input.contactId,
    input.conversationId,
  );

  const configRows = await db
    .select()
    .from(whatsappConfig)
    .where(eq(whatsappConfig.accountId, input.accountId));
  const sorted = sortWhatsAppConfigs(configRows.map(serializeWhatsappConfig));
  const config = conv.whatsappConfigId
    ? (sorted.find((c) => c.id === conv.whatsappConfigId) ?? sorted[0])
    : sorted[0];

  if (!config) {
    throw new Error(t("send.notConfigured"));
  }

  const accessToken = decrypt(config.access_token);

  const templateRow =
    input.kind === "template"
      ? await resolveTemplateRowDb(
          db,
          input.accountId,
          input.templateName,
          input.language,
          config.waba_id ?? null,
        )
      : null;

  const { waMessageId } = await sendWithPhoneVariants({
    db,
    contactId: contact.id,
    sendTarget,
    attempt: async (phone) => {
      if (input.kind === "template") {
        const r = await sendTemplateMessage({
          phoneNumberId: config.phone_number_id,
          accessToken,
          to: phone,
          templateName: input.templateName,
          language: input.language,
          template: templateRow ?? undefined,
          params: input.params,
        });
        return r.messageId;
      }
      const r = await sendTextMessage({
        phoneNumberId: config.phone_number_id,
        accessToken,
        to: phone,
        text: input.text,
      });
      return r.messageId;
    },
  });

  const contentType = input.kind === "template" ? "template" : "text";
  const contentText =
    input.kind === "text"
      ? input.text
      : templateContentText(templateRow, input.params ?? []);
  const templateName = input.kind === "template" ? input.templateName : null;

  await persistBotMessageAndUpdateConversation({
    db,
    accountId: input.accountId,
    conversationId: input.conversationId,
    contentType,
    contentText,
    previewText:
      input.kind === "template"
        ? (contentText ?? `[template:${input.templateName}]`)
        : input.text,
    mediaUrl: templateHeaderMediaUrl(templateRow),
    templateName,
    waMessageId,
  });

  return { whatsapp_message_id: waMessageId };
}
