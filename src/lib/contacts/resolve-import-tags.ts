import { and, asc, eq, inArray, sql } from "drizzle-orm";
import type { Db } from "@/db";
import { contactTags, tags } from "@/db/schema/crm";

const DEFAULT_TAG_COLOR = "#3b82f6";
const NAME_LOOKUP_CHUNK_SIZE = 50;

function tagKey(name: string): string {
  return name.trim().toLowerCase();
}

async function findTagIdsByName(
  db: Db,
  accountId: string,
  names: string[],
): Promise<Map<string, string>> {
  const wantedKeys = new Set(names.map(tagKey));
  const tagIdByKey = new Map<string, string>();
  const normalizedKeys = [...wantedKeys];

  for (let i = 0; i < normalizedKeys.length; i += NAME_LOOKUP_CHUNK_SIZE) {
    const chunk = normalizedKeys.slice(i, i + NAME_LOOKUP_CHUNK_SIZE);
    const rows = await db
      .select({ id: tags.id, name: tags.name })
      .from(tags)
      .where(
        and(
          eq(tags.accountId, accountId),
          inArray(sql`lower(btrim(${tags.name}))`, chunk),
        ),
      )
      .orderBy(asc(tags.createdAt), asc(tags.id));

    for (const tag of rows) {
      const key = tagKey(tag.name);
      if (wantedKeys.has(key) && !tagIdByKey.has(key)) {
        tagIdByKey.set(key, tag.id);
      }
    }
  }

  return tagIdByKey;
}

interface SupersededTag {
  loserId: string;
  winnerId: string;
}

async function moveContactTagLinks(
  db: Db,
  { loserId, winnerId }: SupersededTag,
): Promise<void> {
  const links = await db
    .select({ contactId: contactTags.contactId })
    .from(contactTags)
    .where(eq(contactTags.tagId, loserId))
    .orderBy(asc(contactTags.contactId));

  if (links.length === 0) return;

  const chunkSize = 500;
  for (let i = 0; i < links.length; i += chunkSize) {
    const chunk = links.slice(i, i + chunkSize).map((row) => ({
      contactId: row.contactId,
      tagId: winnerId,
    }));
    await db
      .insert(contactTags)
      .values(chunk)
      .onConflictDoNothing({
        target: [contactTags.contactId, contactTags.tagId],
      });
  }
}

async function retireSupersededTag(
  db: Db,
  accountId: string,
  superseded: SupersededTag,
): Promise<void> {
  try {
    await moveContactTagLinks(db, superseded);
    await db
      .delete(tags)
      .where(
        and(eq(tags.accountId, accountId), eq(tags.id, superseded.loserId)),
      );
  } catch (error) {
    console.warn(
      "[resolve-import-tags] duplicate tag cleanup failed:",
      error instanceof Error ? error.message : String(error),
    );
  }
}

export interface ResolveImportTagsResult {
  /** Lowercase tag name -> tag id. */
  tagIdByKey: Map<string, string>;
  /** Names that could not be matched and were not created. */
  skippedNames: string[];
}

/**
 * Resolve tag names from a CSV import to tag ids. Existing account tags
 * are matched case-insensitively. Missing names are created when
 * `canCreateTags` is true (admin+); otherwise they are reported in
 * `skippedNames`.
 */
export async function resolveImportTagIds(
  db: Db,
  params: {
    accountId: string;
    userId: string;
    tagNames: string[];
    canCreateTags: boolean;
    defaultColor?: string;
  },
): Promise<ResolveImportTagsResult> {
  const { accountId, userId, tagNames, canCreateTags } = params;
  const defaultColor = params.defaultColor ?? DEFAULT_TAG_COLOR;

  const uniqueNames: string[] = [];
  const seen = new Set<string>();
  for (const raw of tagNames) {
    const name = raw.trim();
    if (!name) continue;
    const key = tagKey(name);
    if (seen.has(key)) continue;
    seen.add(key);
    uniqueNames.push(name);
  }

  if (uniqueNames.length === 0) {
    return { tagIdByKey: new Map(), skippedNames: [] };
  }

  const tagIdByKey = await findTagIdsByName(db, accountId, uniqueNames);

  const skippedNames: string[] = [];
  const toCreate: string[] = [];

  for (const name of uniqueNames) {
    const key = tagKey(name);
    if (tagIdByKey.has(key)) continue;
    if (canCreateTags) toCreate.push(name);
    else skippedNames.push(name);
  }

  if (toCreate.length > 0) {
    const created = await db
      .insert(tags)
      .values(
        toCreate.map((name) => ({
          userId,
          accountId,
          name,
          color: defaultColor,
        })),
      )
      .returning({ id: tags.id, name: tags.name });

    const canonical = await findTagIdsByName(db, accountId, toCreate);
    const supersededTags: SupersededTag[] = [];
    for (const tag of created) {
      const key = tagKey(tag.name);
      const winnerId = canonical.get(key);
      if (!winnerId) {
        tagIdByKey.set(key, tag.id);
      } else {
        tagIdByKey.set(key, winnerId);
        if (winnerId !== tag.id) {
          supersededTags.push({ loserId: tag.id, winnerId });
        }
      }
    }

    for (const superseded of supersededTags) {
      await retireSupersededTag(db, accountId, superseded);
    }
  }

  return { tagIdByKey, skippedNames };
}

export interface ContactTagAssignment {
  contactId: string;
  tagNames: string[];
}

/**
 * Insert contact_tags rows for imported contacts (ignores duplicates).
 */
export async function assignImportedContactTags(
  db: Db,
  assignments: ContactTagAssignment[],
  tagIdByKey: Map<string, string>,
): Promise<number> {
  const rows: { contactId: string; tagId: string }[] = [];

  for (const { contactId, tagNames } of assignments) {
    const assignedTagIds = new Set<string>();
    for (const name of tagNames) {
      const tagId = tagIdByKey.get(name.trim().toLowerCase());
      if (!tagId || assignedTagIds.has(tagId)) continue;
      assignedTagIds.add(tagId);
      rows.push({ contactId, tagId });
    }
  }

  if (rows.length === 0) return 0;

  const chunkSize = 100;
  let assigned = 0;

  for (let i = 0; i < rows.length; i += chunkSize) {
    const chunk = rows.slice(i, i + chunkSize);
    await db
      .insert(contactTags)
      .values(chunk)
      .onConflictDoNothing({
        target: [contactTags.contactId, contactTags.tagId],
      });
    assigned += chunk.length;
  }

  return assigned;
}
