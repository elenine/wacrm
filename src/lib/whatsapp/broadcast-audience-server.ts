import { and, asc, count, desc, eq, ilike, inArray, ne } from 'drizzle-orm';
import type { Db } from '@/db';
import {
  contactCustomValues,
  contacts,
  contactTags,
  customFields,
} from '@/db/schema';
import { serializeContact } from '@/db/serializers';
import { isUniqueViolation, normalizeKey } from '@/lib/contacts/dedupe';
import type {
  AudienceConfig,
  CsvAudienceRow,
  CustomFieldFilter,
} from '@/lib/broadcast-audience';
import type { Contact } from '@/types';

function chunk<T>(items: readonly T[], size = 200): T[][] {
  if (size <= 0) {
    throw new RangeError('chunk size must be positive');
  }
  const result: T[][] = [];
  for (let i = 0; i < items.length; i += size) {
    result.push(items.slice(i, i + size));
  }
  return result;
}

function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

async function fetchTaggedContactIdsForAccount(
  db: Db,
  accountId: string,
  tagIds: readonly string[],
): Promise<Set<string>> {
  if (tagIds.length === 0) return new Set();
  const ids = new Set<string>();
  for (const slice of chunk(tagIds, 200)) {
    const rows = await db
      .select({ contactId: contactTags.contactId })
      .from(contactTags)
      .innerJoin(contacts, eq(contactTags.contactId, contacts.id))
      .where(
        and(
          eq(contacts.accountId, accountId),
          inArray(contactTags.tagId, slice),
        ),
      );
    for (const row of rows) ids.add(row.contactId);
  }
  return ids;
}

async function fetchCustomFieldContactIdsForAccount(
  db: Db,
  accountId: string,
  filter: CustomFieldFilter,
): Promise<Set<string>> {
  const [field] = await db
    .select({ id: customFields.id })
    .from(customFields)
    .where(
      and(
        eq(customFields.id, filter.fieldId),
        eq(customFields.accountId, accountId),
      ),
    )
    .limit(1);

  if (!field) return new Set();

  const conditions = [
    eq(contacts.accountId, accountId),
    eq(contactCustomValues.customFieldId, filter.fieldId),
  ];
  if (filter.operator === 'is') {
    conditions.push(eq(contactCustomValues.value, filter.value));
  } else if (filter.operator === 'is_not') {
    conditions.push(ne(contactCustomValues.value, filter.value));
  } else {
    conditions.push(
      ilike(contactCustomValues.value, `%${escapeLike(filter.value)}%`),
    );
  }

  const rows = await db
    .select({ contactId: contactCustomValues.contactId })
    .from(contactCustomValues)
    .innerJoin(contacts, eq(contactCustomValues.contactId, contacts.id))
    .where(and(...conditions));

  return new Set(rows.map((r) => r.contactId));
}

async function fetchExcludedIdsForAccount(
  db: Db,
  accountId: string,
  audience: AudienceConfig,
): Promise<Set<string>> {
  if (!audience.excludeTagIds || audience.excludeTagIds.length === 0) {
    return new Set();
  }
  return fetchTaggedContactIdsForAccount(db, accountId, audience.excludeTagIds);
}

async function upsertCsvContactsForAccount(
  db: Db,
  accountId: string,
  userId: string,
  csvRows: CsvAudienceRow[],
): Promise<Contact[]> {
  if (csvRows.length === 0) return [];

  const uniqueByKey = new Map<string, CsvAudienceRow>();
  for (const row of csvRows) {
    const key = normalizeKey(row.phone);
    if (key && !uniqueByKey.has(key)) uniqueByKey.set(key, row);
  }
  const keys = [...uniqueByKey.keys()];
  if (keys.length === 0) return [];

  const byKey = new Map<string, Contact>();
  for (const slice of chunk(keys, 200)) {
    const existing = await db
      .select()
      .from(contacts)
      .where(
        and(
          eq(contacts.accountId, accountId),
          inArray(contacts.phoneNormalized, slice),
        ),
      );
    for (const row of existing) {
      const c = serializeContact(row);
      const key = normalizeKey(c.phone ?? '');
      if (key) byKey.set(key, c);
    }
  }

  const missing = keys
    .filter((k) => !byKey.has(k))
    .map((k) => uniqueByKey.get(k)!)
    .map((row) => ({
      userId,
      accountId,
      phone: row.phone,
      name: row.name ?? null,
    }));

  for (const batch of chunk(missing, 200)) {
    try {
      const inserted = await db
        .insert(contacts)
        .values(batch)
        .onConflictDoNothing()
        .returning();
      for (const row of inserted) {
        const c = serializeContact(row);
        const key = normalizeKey(c.phone ?? '');
        if (key) byKey.set(key, c);
      }
    } catch (err) {
      if (!isUniqueViolation(err)) throw err;
    }
  }

  // Re-fetch any keys that lost a concurrent insert race.
  const stillMissing = keys.filter((k) => !byKey.has(k));
  if (stillMissing.length > 0) {
    for (const slice of chunk(stillMissing, 200)) {
      const raced = await db
        .select()
        .from(contacts)
        .where(
          and(
            eq(contacts.accountId, accountId),
            inArray(contacts.phoneNormalized, slice),
          ),
        );
      for (const row of raced) {
        const c = serializeContact(row);
        const key = normalizeKey(c.phone ?? '');
        if (key) byKey.set(key, c);
      }
    }
  }

  return keys
    .map((k) => byKey.get(k))
    .filter((c): c is Contact => Boolean(c));
}

export async function countAudienceForAccount(
  db: Db,
  accountId: string,
  audience: AudienceConfig,
): Promise<number | null> {
  if (audience.type === 'csv') {
    if (!audience.csvContacts || audience.csvContacts.length === 0) return null;
    if (!audience.excludeTagIds || audience.excludeTagIds.length === 0) {
      return audience.csvContacts.length;
    }
    const excluded = await fetchExcludedIdsForAccount(db, accountId, audience);
    if (excluded.size === 0) return audience.csvContacts.length;

    const keys = new Set<string>();
    for (const row of audience.csvContacts) {
      const k = normalizeKey(row.phone);
      if (k) keys.add(k);
    }
    let excludedCount = 0;
    for (const slice of chunk([...keys], 200)) {
      const matched = await db
        .select({ id: contacts.id })
        .from(contacts)
        .where(
          and(
            eq(contacts.accountId, accountId),
            inArray(contacts.phoneNormalized, slice),
          ),
        );
      for (const m of matched) {
        if (excluded.has(m.id)) excludedCount++;
      }
    }
    return Math.max(0, audience.csvContacts.length - excludedCount);
  }

  if (audience.type === 'all') {
    const [totalRow] = await db
      .select({ value: count() })
      .from(contacts)
      .where(eq(contacts.accountId, accountId));
    const total = Number(totalRow?.value ?? 0);
    const excluded = await fetchExcludedIdsForAccount(db, accountId, audience);
    return Math.max(0, total - excluded.size);
  }

  if (audience.type === 'custom_field' && !audience.customField?.value) {
    return null;
  }

  let ids: Set<string> | null = null;
  if (audience.type === 'tags' && audience.tagIds && audience.tagIds.length > 0) {
    ids = await fetchTaggedContactIdsForAccount(db, accountId, audience.tagIds);
  } else if (audience.type === 'custom_field' && audience.customField?.fieldId) {
    ids = await fetchCustomFieldContactIdsForAccount(
      db,
      accountId,
      audience.customField,
    );
  }

  if (!ids) return null;
  const excluded = await fetchExcludedIdsForAccount(db, accountId, audience);
  let size = 0;
  for (const id of ids) if (!excluded.has(id)) size++;
  return size;
}

export async function resolveAudienceContactsForAccount(
  db: Db,
  accountId: string,
  userId: string,
  audience: AudienceConfig,
): Promise<{
  contacts: Contact[];
  customValues: Record<string, Record<string, string>>;
}> {
  const excluded = await fetchExcludedIdsForAccount(db, accountId, audience);
  const keep = (c: Contact) => !excluded.has(c.id);

  let resolvedContacts: Contact[] = [];

  if (audience.type === 'all') {
    const rows = await db
      .select()
      .from(contacts)
      .where(eq(contacts.accountId, accountId))
      .orderBy(desc(contacts.createdAt), asc(contacts.id));
    resolvedContacts = rows.map(serializeContact).filter(keep);
  } else if (audience.type === 'csv') {
    if (audience.csvContacts && audience.csvContacts.length > 0) {
      resolvedContacts = (
        await upsertCsvContactsForAccount(
          db,
          accountId,
          userId,
          audience.csvContacts,
        )
      ).filter(keep);
    }
  } else {
    let ids: Set<string> | null = null;
    if (audience.type === 'tags' && audience.tagIds && audience.tagIds.length > 0) {
      ids = await fetchTaggedContactIdsForAccount(db, accountId, audience.tagIds);
    } else if (
      audience.type === 'custom_field' &&
      audience.customField?.fieldId
    ) {
      ids = await fetchCustomFieldContactIdsForAccount(
        db,
        accountId,
        audience.customField,
      );
    }

    const wanted = ids ? [...ids].filter((id) => !excluded.has(id)) : [];
    for (const slice of chunk(wanted, 200)) {
      const rows = await db
        .select()
        .from(contacts)
        .where(
          and(eq(contacts.accountId, accountId), inArray(contacts.id, slice)),
        )
        .orderBy(asc(contacts.id));
      for (const row of rows) {
        resolvedContacts.push(serializeContact(row));
      }
    }
  }

  const customValues: Record<string, Record<string, string>> = {};
  const contactIds = resolvedContacts.map((c) => c.id);
  for (const slice of chunk(contactIds, 200)) {
    const rows = await db
      .select({
        contactId: contactCustomValues.contactId,
        customFieldId: contactCustomValues.customFieldId,
        value: contactCustomValues.value,
      })
      .from(contactCustomValues)
      .where(inArray(contactCustomValues.contactId, slice));

    for (const row of rows) {
      let bucket = customValues[row.contactId];
      if (!bucket) {
        bucket = {};
        customValues[row.contactId] = bucket;
      }
      bucket[row.customFieldId] = row.value ?? '';
    }
  }

  return { contacts: resolvedContacts, customValues };
}
