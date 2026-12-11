import { and, asc, eq, inArray, sql } from "drizzle-orm";
import type { Db } from "@/db";
import {
  accounts,
  contacts,
  contactTags,
  tags,
  whatsappConfig,
} from "@/db/schema";
import { serializeWhatsappConfig } from "@/db/serializers";
import { isUuid } from "@/lib/api/v1/pagination";
import { runAutomationsForTrigger } from "@/lib/automations/engine";
import { isUniqueViolation, pickBestPhoneMatch } from "@/lib/contacts/dedupe";
import { sortWhatsAppConfigs } from "@/lib/whatsapp/config-lookup";
import {
  normalizePhone,
  parseInternationalPhone,
  phoneVariants,
} from "@/lib/whatsapp/phone-utils";

export const CONTACT_SELECT = "*, contact_tags(tags(*))";

export interface ApiContact {
  id: string;
  phone: string;
  name: string | null;
  email: string | null;
  company: string | null;
  avatar_url: string | null;
  tags: { id: string; name: string; color: string }[];
  created_at: string;
  updated_at: string;
}

export class ContactError extends Error {
  readonly status: number;
  constructor(message: string, status: number) {
    super(message);
    this.name = "ContactError";
    this.status = status;
  }
}

type RawTagJoin = {
  tags: { id: string; name: string; color: string } | null;
};

/** Flatten a row (with optional `contact_tags`) into the public contact shape. */
export function serializeContact(row: Record<string, unknown>): ApiContact {
  const joins = (row.contact_tags as RawTagJoin[] | undefined) ?? [];
  return {
    id: row.id as string,
    phone: row.phone as string,
    name: (row.name as string | null) ?? null,
    email: (row.email as string | null) ?? null,
    company: (row.company as string | null) ?? null,
    avatar_url: (row.avatar_url as string | null) ?? null,
    tags: joins
      .map((j) => j.tags)
      .filter((t): t is NonNullable<RawTagJoin["tags"]> => t != null)
      .map((t) => ({ id: t.id, name: t.name, color: t.color })),
    created_at: row.created_at as string,
    updated_at: row.updated_at as string,
  };
}

/**
 * Batch-load tags for a list of Drizzle `contacts` rows and return `ApiContact[]`.
 */
export async function hydrateApiContacts(
  db: Db,
  rows: Array<typeof contacts.$inferSelect>,
): Promise<ApiContact[]> {
  if (rows.length === 0) return [];
  const ids = rows.map((r) => r.id);

  const joinRows = await db
    .select({
      contactId: contactTags.contactId,
      tagId: tags.id,
      tagName: tags.name,
      tagColor: tags.color,
    })
    .from(contactTags)
    .innerJoin(tags, eq(tags.id, contactTags.tagId))
    .where(inArray(contactTags.contactId, ids));

  const tagsByContact = new Map<
    string,
    { id: string; name: string; color: string }[]
  >();
  for (const j of joinRows) {
    const list = tagsByContact.get(j.contactId) ?? [];
    list.push({ id: j.tagId, name: j.tagName, color: j.tagColor });
    tagsByContact.set(j.contactId, list);
  }

  return rows.map((r) => ({
    id: r.id,
    phone: r.phone,
    name: r.name ?? null,
    email: r.email ?? null,
    company: r.company ?? null,
    avatar_url: r.avatarUrl ?? null,
    tags: tagsByContact.get(r.id) ?? [],
    created_at: r.createdAt?.toISOString() ?? new Date(0).toISOString(),
    updated_at: r.updatedAt?.toISOString() ?? new Date(0).toISOString(),
  }));
}

/**
 * Resolve the audit `user_id` for API-created rows: WhatsApp config owner,
 * falling back to the account owner when there's no config yet.
 */
export async function resolveAuditUserId(
  db: Db,
  accountId: string,
): Promise<string> {
  const configRows = await db
    .select()
    .from(whatsappConfig)
    .where(eq(whatsappConfig.accountId, accountId));
  const sorted = sortWhatsAppConfigs(configRows.map(serializeWhatsappConfig));
  const configOwner = sorted[0]?.user_id;
  if (configOwner) return configOwner;

  const [account] = await db
    .select({ ownerUserId: accounts.ownerUserId })
    .from(accounts)
    .where(eq(accounts.id, accountId))
    .limit(1);

  if (!account?.ownerUserId) {
    throw new ContactError("Account owner could not be resolved", 500);
  }
  return account.ownerUserId;
}

export interface ContactInput {
  phone: string;
  name?: string | null;
  email?: string | null;
  company?: string | null;
}

async function findExistingContactDb(
  db: Db,
  accountId: string,
  phone: string,
): Promise<typeof contacts.$inferSelect | null> {
  const normalized = normalizePhone(phone);
  if (!normalized) return null;

  const candidates = await db
    .select()
    .from(contacts)
    .where(
      and(
        eq(contacts.accountId, accountId),
        inArray(contacts.phoneNormalized, phoneVariants(normalized)),
      ),
    );

  return pickBestPhoneMatch(candidates, phone);
}

/**
 * Find (by fuzzy phone match) or create a contact in `accountId`.
 */
export async function findOrCreateContact(
  db: Db,
  accountId: string,
  auditUserId: string,
  input: ContactInput,
): Promise<{ id: string; created: boolean }> {
  const sanitized = parseInternationalPhone(input.phone);
  if (!sanitized) {
    throw new ContactError(
      "'phone' must be an international phone number with a leading + and country code (e.g. +14155550123)",
      400,
    );
  }

  const existing = await findExistingContactDb(db, accountId, sanitized);
  if (existing) return { id: existing.id, created: false };

  try {
    const [created] = await db
      .insert(contacts)
      .values({
        accountId,
        userId: auditUserId,
        phone: sanitized,
        name: input.name ?? sanitized,
        email: input.email ?? null,
        company: input.company ?? null,
      })
      .returning({ id: contacts.id });

    if (!created) {
      throw new ContactError("Failed to create contact", 500);
    }
    return { id: created.id, created: true };
  } catch (err) {
    if (
      isUniqueViolation(err) ||
      isUniqueViolation((err as { cause?: unknown })?.cause)
    ) {
      const raced = await findExistingContactDb(db, accountId, sanitized);
      if (raced) return { id: raced.id, created: false };
    }
    if (err instanceof ContactError) throw err;
    console.error("[api/v1/contacts] create error:", err);
    throw new ContactError("Failed to create contact", 500);
  }
}

export async function setContactTags(
  db: Db,
  accountId: string,
  auditUserId: string,
  contactId: string,
  tagNames: string[],
): Promise<void> {
  await syncContactTags(db, accountId, auditUserId, contactId, tagNames, true);
}

export async function addContactTags(
  db: Db,
  accountId: string,
  auditUserId: string,
  contactId: string,
  tagNames: string[],
): Promise<void> {
  await syncContactTags(db, accountId, auditUserId, contactId, tagNames, false);
}

const DEFAULT_TAG_COLOR = "#3b82f6";

async function resolveOrCreateTagIds(
  db: Db,
  accountId: string,
  userId: string,
  tagNames: string[],
): Promise<Map<string, string>> {
  const uniqueNames: string[] = [];
  const seen = new Set<string>();
  for (const raw of tagNames) {
    const name = raw.trim();
    if (!name) continue;
    const key = name.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    uniqueNames.push(name);
  }

  const tagIdByKey = new Map<string, string>();
  if (uniqueNames.length === 0) return tagIdByKey;

  const lowerWanted = [...seen];
  const existing = await db
    .select({ id: tags.id, name: tags.name })
    .from(tags)
    .where(
      and(
        eq(tags.accountId, accountId),
        inArray(sql`lower(${tags.name})`, lowerWanted),
      ),
    )
    .orderBy(asc(tags.createdAt), asc(tags.id));

  for (const row of existing) {
    const key = row.name.trim().toLowerCase();
    if (!tagIdByKey.has(key)) {
      tagIdByKey.set(key, row.id);
    }
  }

  const toCreate = uniqueNames.filter(
    (name) => !tagIdByKey.has(name.toLowerCase()),
  );
  if (toCreate.length > 0) {
    const inserted = await db
      .insert(tags)
      .values(
        toCreate.map((name) => ({
          userId,
          accountId,
          name,
          color: DEFAULT_TAG_COLOR,
        })),
      )
      .returning({ id: tags.id, name: tags.name });

    for (const row of inserted) {
      const key = row.name.trim().toLowerCase();
      if (!tagIdByKey.has(key)) {
        tagIdByKey.set(key, row.id);
      }
    }
  }

  return tagIdByKey;
}

async function syncContactTags(
  db: Db,
  accountId: string,
  auditUserId: string,
  contactId: string,
  tagNames: string[],
  removeUnrequested: boolean,
): Promise<void> {
  const tagIdByKey = await resolveOrCreateTagIds(
    db,
    accountId,
    auditUserId,
    tagNames,
  );

  const desired = new Set<string>();
  for (const raw of tagNames) {
    const key = raw.trim().toLowerCase();
    if (!key) continue;
    const tagId = tagIdByKey.get(key);
    if (tagId) desired.add(tagId);
  }

  const current = await db
    .select({ tagId: contactTags.tagId })
    .from(contactTags)
    .where(eq(contactTags.contactId, contactId));

  const existing = new Set(current.map((r) => r.tagId));
  const toAdd = [...desired].filter((id) => !existing.has(id));
  const toRemove = removeUnrequested
    ? [...existing].filter((id) => !desired.has(id))
    : [];

  if (toRemove.length > 0) {
    await db
      .delete(contactTags)
      .where(
        and(
          eq(contactTags.contactId, contactId),
          inArray(contactTags.tagId, toRemove),
        ),
      );
  }

  for (const tagId of toAdd) {
    const inserted = await db
      .insert(contactTags)
      .values({ contactId, tagId })
      .onConflictDoNothing()
      .returning({ id: contactTags.id });

    if (inserted.length > 0) {
      await runAutomationsForTrigger(
        {
          accountId,
          triggerType: "tag_added",
          contactId,
          context: { tag_id: tagId, vars: { _tag_chain_depth: 1 } },
        },
        db,
      );
    }
  }
}

/** Fetch + serialize a single contact scoped to the account, or null. */
export async function getContactById(
  db: Db,
  accountId: string,
  contactId: string,
): Promise<ApiContact | null> {
  if (!isUuid(contactId)) return null;

  const [row] = await db
    .select()
    .from(contacts)
    .where(and(eq(contacts.id, contactId), eq(contacts.accountId, accountId)))
    .limit(1);

  if (!row) return null;
  const [hydrated] = await hydrateApiContacts(db, [row]);
  return hydrated ?? null;
}

export { contactSearchFilter } from "@/lib/contacts/search-filter";
