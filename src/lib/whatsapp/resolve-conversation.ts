import { and, asc, eq } from 'drizzle-orm';
import type { Db } from '@/db';
import { accounts, contacts, conversations } from '@/db/schema';
import { serializeConversation } from '@/db/serializers';
import { findExistingContact, isUniqueViolation } from '@/lib/contacts/dedupe';
import { publishRealtimeEvent } from '@/lib/realtime/publish';
import { resolveWhatsAppConfig } from '@/lib/whatsapp/config-lookup';
import { parseInternationalPhone } from '@/lib/whatsapp/phone-utils';
import { SendMessageError } from '@/lib/whatsapp/send-message';

export interface ResolvedConversation {
  conversationId: string;
  contactId: string;
  contactCreated: boolean;
  conversationCreated: boolean;
}

export async function resolveAuditUserIdForWhatsapp(
  db: Db,
  accountId: string,
): Promise<string> {
  const { config } = await resolveWhatsAppConfig(db, accountId);
  if (config?.user_id) return config.user_id;

  const [account] = await db
    .select({ ownerUserId: accounts.ownerUserId })
    .from(accounts)
    .where(eq(accounts.id, accountId))
    .limit(1);

  if (!account?.ownerUserId) {
    throw new SendMessageError(
      'db_error',
      'Account owner could not be resolved',
      500,
    );
  }
  return account.ownerUserId;
}

export async function findOrCreateContactByPhone(
  db: Db,
  accountId: string,
  auditUserId: string,
  input: {
    phone: string;
    name?: string | null;
    email?: string | null;
    company?: string | null;
  },
): Promise<{ id: string; created: boolean }> {
  const sanitized = parseInternationalPhone(input.phone);
  if (!sanitized) {
    throw new SendMessageError(
      'bad_request',
      "'phone' must be an international phone number with a leading + and country code (e.g. +14155550123)",
      400,
    );
  }

  const existing = await findExistingContact(db, accountId, sanitized);
  if (existing) return { id: existing.id, created: false };

  try {
    const [created] = await db
      .insert(contacts)
      .values({
        accountId,
        userId: auditUserId,
        phone: sanitized,
        name: input.name || sanitized,
        email: input.email ?? null,
        company: input.company ?? null,
      })
      .returning({ id: contacts.id });

    if (created) {
      return { id: created.id, created: true };
    }
  } catch (createErr) {
    if (isUniqueViolation(createErr)) {
      const raced = await findExistingContact(db, accountId, sanitized);
      if (raced) return { id: raced.id, created: false };
    }
    console.error('[resolve-conversation] contact create error:', createErr);
    throw new SendMessageError('db_error', 'Failed to create contact', 500);
  }

  throw new SendMessageError('db_error', 'Failed to create contact', 500);
}

export async function resolveConversationByPhone(
  db: Db,
  accountId: string,
  phone: string,
  name?: string | null,
  whatsappConfigId?: string | null,
): Promise<ResolvedConversation> {
  const sanitized = parseInternationalPhone(phone);
  if (!sanitized) {
    throw new SendMessageError(
      'bad_request',
      "'to' must be an international phone number with a leading + and country code (e.g. +14155550123)",
      400,
    );
  }

  const { config } = await resolveWhatsAppConfig(db, accountId, {
    configId: whatsappConfigId,
    strict: Boolean(whatsappConfigId),
  });
  if (!config) {
    throw new SendMessageError(
      'whatsapp_not_configured',
      'WhatsApp not configured. Please set up your WhatsApp integration first.',
      400,
    );
  }

  const ownerUserId = await resolveAuditUserIdForWhatsapp(db, accountId);

  const contactResult = await findOrCreateContactByPhone(
    db,
    accountId,
    ownerUserId,
    { phone, name },
  );

  const conversation = await findOrCreateConversationRow(
    db,
    accountId,
    contactResult.id,
    ownerUserId,
    config.id ?? null,
  );

  return {
    conversationId: conversation.id,
    contactId: contactResult.id,
    contactCreated: contactResult.created,
    conversationCreated: conversation.created,
  };
}

async function findOrCreateConversationRow(
  db: Db,
  accountId: string,
  contactId: string,
  ownerUserId: string,
  whatsappConfigId: string | null,
): Promise<{ id: string; created: boolean }> {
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

  try {
    const existingId = await findExisting();
    if (existingId) {
      return { id: existingId, created: false };
    }
  } catch (findErr) {
    console.error('[resolve-conversation] conversation lookup error:', findErr);
    throw new SendMessageError('db_error', 'Failed to resolve conversation', 500);
  }

  try {
    const [newConv] = await db
      .insert(conversations)
      .values({
        accountId,
        userId: ownerUserId,
        contactId,
        whatsappConfigId: whatsappConfigId ?? null,
      })
      .returning();

    if (newConv) {
      publishRealtimeEvent(accountId, {
        table: 'conversations',
        eventType: 'INSERT',
        new: serializeConversation(newConv),
        old: {},
      });
      return { id: newConv.id, created: true };
    }
  } catch (convErr) {
    if (isUniqueViolation(convErr)) {
      const racedId = await findExisting();
      if (racedId) return { id: racedId, created: false };
    }
    console.error('[resolve-conversation] conversation create error:', convErr);
    throw new SendMessageError('db_error', 'Failed to create conversation', 500);
  }

  throw new SendMessageError('db_error', 'Failed to create conversation', 500);
}
