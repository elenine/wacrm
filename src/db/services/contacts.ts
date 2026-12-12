import { and, asc, eq, inArray, sql, type SQL } from "drizzle-orm";
import type { Db } from "@/db";
import { contactTags, tags } from "@/db/schema/crm";
import { serializeTag } from "@/db/serializers";

export interface FilteredContactRow {
  id: string;
  user_id: string;
  account_id: string;
  phone: string;
  phone_normalized: string | null;
  wa_user_id: string | null;
  wa_parent_user_id: string | null;
  wa_username: string | null;
  name: string | null;
  email: string | null;
  company: string | null;
  avatar_url: string | null;
  preferred_language: "en" | "si" | "ta" | null;
  language_prompted_at: string | null;
  created_at: string | null;
  updated_at: string | null;
}

export async function filterContactsByTags(
  db: Db,
  args: {
    accountId: string;
    tagIds: string[];
    search?: string | null;
    limit: number;
    offset: number;
    /** Extra predicate on the aliased `c` contacts table (visibility). */
    extraWhere?: SQL;
  },
): Promise<{ contacts: FilteredContactRow[]; totalCount: number }> {
  if (args.tagIds.length === 0) {
    return { contacts: [], totalCount: 0 };
  }

  const trimmedSearch = args.search?.trim() || null;
  const searchPattern = trimmedSearch ? `%${trimmedSearch}%` : null;
  const tagArraySql = sql`ARRAY[${sql.join(
    args.tagIds.map((id) => sql`${id}::uuid`),
    sql`, `,
  )}]::uuid[]`;

  const result = await db.execute<{
    contact: FilteredContactRow;
    total_count: string | number;
  }>(sql`
    WITH matched AS (
      SELECT DISTINCT c.id, c.created_at
      FROM contacts c
      JOIN contact_tags ct ON ct.contact_id = c.id
      WHERE c.account_id = ${args.accountId}::uuid
        AND ct.tag_id = ANY(${tagArraySql})
        AND ${args.extraWhere ?? sql`TRUE`}
        AND (
          ${searchPattern}::text IS NULL
          OR c.name ILIKE ${searchPattern}
          OR c.phone ILIKE ${searchPattern}
          OR c.email ILIKE ${searchPattern}
        )
    ),
    page AS (
      SELECT id, count(*) OVER() AS total_count
      FROM matched
      ORDER BY created_at DESC, id
      LIMIT ${args.limit} OFFSET ${args.offset}
    )
    SELECT to_jsonb(c) AS contact, page.total_count
    FROM page
    JOIN contacts c ON c.id = page.id
    ORDER BY c.created_at DESC, c.id
  `);

  const totalCount =
    result.rows.length > 0 ? Number(result.rows[0].total_count) : 0;

  return {
    contacts: result.rows.map((r) => r.contact),
    totalCount,
  };
}

export async function fetchContactTagsMap(
  db: Db,
  accountId: string,
  contactIds: string[],
): Promise<Map<string, ReturnType<typeof serializeTag>[]>> {
  const map = new Map<string, ReturnType<typeof serializeTag>[]>();
  if (contactIds.length === 0) return map;

  const rows = await db
    .select({
      contactId: contactTags.contactId,
      tag: tags,
    })
    .from(contactTags)
    .innerJoin(tags, eq(contactTags.tagId, tags.id))
    .where(
      and(
        inArray(contactTags.contactId, contactIds),
        eq(tags.accountId, accountId),
      ),
    )
    .orderBy(asc(tags.name));

  for (const row of rows) {
    const bucket = map.get(row.contactId) ?? [];
    bucket.push(serializeTag(row.tag));
    map.set(row.contactId, bucket);
  }

  return map;
}
