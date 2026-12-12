import { createFileRoute } from "@tanstack/react-router";
import { and, count, eq, ilike, inArray, notInArray, sql } from "drizzle-orm";
import {
  contactCustomValues,
  contacts,
  contactTags,
  customFields,
} from "@/db/schema";
import { serializeContact } from "@/db/serializers";
import type { AudienceConfig } from "@/lib/broadcast-audience";
import { isUuid } from "@/lib/api/v1/pagination";
import { getCurrentAccount, requireRole, toErrorResponse } from "@/lib/auth/account";
import { contactVisibilitySql, loadNumberAccess } from "@/lib/auth/number-access";
import { normalizePhoneKey } from "@/lib/contacts/dedupe";

function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, "\\$&");
}

function chunk<T>(items: readonly T[], size = 200): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) {
    out.push(items.slice(i, i + size));
  }
  return out;
}

function validUuidArray(values: unknown): string[] | null {
  if (values === undefined) return [];
  if (!Array.isArray(values)) return null;
  const cleaned: string[] = [];
  for (const v of values) {
    if (typeof v !== "string" || !isUuid(v)) return null;
    cleaned.push(v);
  }
  return [...new Set(cleaned)];
}

export const Route = createFileRoute("/api/broadcasts/audience")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        try {
          const body = (await request.json().catch(() => null)) as {
            mode?: unknown;
            audience?: AudienceConfig;
          } | null;

          const mode = body?.mode === "resolve" ? "resolve" : "count";
          const ctx =
            mode === "resolve"
              ? await requireRole(request, "agent")
              : await getCurrentAccount(request);

          const audience = body?.audience;
          if (!audience || typeof audience !== "object") {
            return Response.json(
              { error: "audience config is required" },
              { status: 400 },
            );
          }

          const excludeTagIds = validUuidArray(audience.excludeTagIds);
          if (excludeTagIds === null) {
            return Response.json(
              { error: "Invalid excludeTagIds" },
              { status: 400 },
            );
          }

          const excludedContactIds =
            excludeTagIds.length > 0
              ? new Set(
                  (
                    await ctx.db
                      .selectDistinct({ contactId: contactTags.contactId })
                      .from(contactTags)
                      .innerJoin(contacts, eq(contactTags.contactId, contacts.id))
                      .where(
                        and(
                          eq(contacts.accountId, ctx.accountId),
                          inArray(contactTags.tagId, excludeTagIds),
                        ),
                      )
                  ).map((r) => r.contactId),
                )
              : new Set<string>();

          // Members can only target contacts they can see: everything else
          // is treated as excluded.
          const visibility = contactVisibilitySql(
            await loadNumberAccess(ctx),
            ctx.userId,
          );
          if (visibility) {
            const hidden = await ctx.db
              .select({ id: contacts.id })
              .from(contacts)
              .where(
                and(
                  eq(contacts.accountId, ctx.accountId),
                  sql`NOT ${visibility}`,
                ),
              );
            for (const row of hidden) excludedContactIds.add(row.id);
          }

          // Fast CSV branch handles its own deduplication & optional creation.
          if (audience.type === "csv") {
            const rawCsv = Array.isArray(audience.csvContacts)
              ? audience.csvContacts
              : [];
            const uniqueByKey = new Map<string, { phone: string; name?: string }>();
            for (const row of rawCsv) {
              if (!row || typeof row.phone !== "string") continue;
              const key = normalizePhoneKey(row.phone);
              if (key && !uniqueByKey.has(key)) {
                uniqueByKey.set(key, {
                  phone: row.phone.trim(),
                  name: typeof row.name === "string" ? row.name.trim() || undefined : undefined,
                });
              }
            }
            const keys = [...uniqueByKey.keys()];
            if (keys.length === 0) {
              return Response.json(
                mode === "count" ? { count: 0 } : { contacts: [], customValues: {} },
              );
            }

            if (mode === "count") {
              if (excludedContactIds.size === 0) {
                return Response.json({ count: keys.length });
              }
              let excludedCsvCount = 0;
              for (const keySlice of chunk(keys)) {
                const matched = await ctx.db
                  .select({ id: contacts.id })
                  .from(contacts)
                  .where(
                    and(
                      eq(contacts.accountId, ctx.accountId),
                      inArray(contacts.phoneNormalized, keySlice),
                    ),
                  );
                for (const row of matched) {
                  if (excludedContactIds.has(row.id)) excludedCsvCount += 1;
                }
              }
              return Response.json({
                count: Math.max(0, keys.length - excludedCsvCount),
              });
            }

            // Resolve: ensure every CSV phone exists as a contact in ctx.accountId
            const existingKeys = new Set<string>();
            for (const keySlice of chunk(keys)) {
              const rows = await ctx.db
                .select({ phoneNormalized: contacts.phoneNormalized })
                .from(contacts)
                .where(
                  and(
                    eq(contacts.accountId, ctx.accountId),
                    inArray(contacts.phoneNormalized, keySlice),
                  ),
                );
              for (const r of rows) {
                if (r.phoneNormalized) existingKeys.add(r.phoneNormalized);
              }
            }

            const missing = keys
              .filter((k) => !existingKeys.has(k))
              .map((k) => uniqueByKey.get(k)!);

            for (const batch of chunk(missing, 200)) {
              await ctx.db
                .insert(contacts)
                .values(
                  batch.map((c) => ({
                    accountId: ctx.accountId,
                    userId: ctx.userId,
                    phone: c.phone,
                    name: c.name ?? null,
                  })),
                )
                .onConflictDoNothing();
            }

            const resolvedContacts: (typeof contacts.$inferSelect)[] = [];
            for (const keySlice of chunk(keys)) {
              const rows = await ctx.db
                .select()
                .from(contacts)
                .where(
                  and(
                    eq(contacts.accountId, ctx.accountId),
                    inArray(contacts.phoneNormalized, keySlice),
                  ),
                );
              for (const row of rows) {
                if (!excludedContactIds.has(row.id)) {
                  resolvedContacts.push(row);
                }
              }
            }

            const customValues = await loadCustomValuesIndex(
              ctx.db,
              ctx.accountId,
              resolvedContacts.map((c) => c.id),
            );

            return Response.json({
              contacts: resolvedContacts.map(serializeContact),
              customValues,
            });
          }

          // Determine candidate contact IDs for non-CSV audience types.
          let candidateIds: string[] | null = null;

          if (audience.type === "tags") {
            const tagIds = validUuidArray(audience.tagIds);
            if (!tagIds || tagIds.length === 0) {
              return Response.json(
                mode === "count" ? { count: null } : { contacts: [], customValues: {} },
              );
            }
            const taggedRows = await ctx.db
              .selectDistinct({ contactId: contactTags.contactId })
              .from(contactTags)
              .innerJoin(contacts, eq(contactTags.contactId, contacts.id))
              .where(
                and(
                  eq(contacts.accountId, ctx.accountId),
                  inArray(contactTags.tagId, tagIds),
                ),
              );
            candidateIds = taggedRows
              .map((r) => r.contactId)
              .filter((id) => !excludedContactIds.has(id));
          } else if (audience.type === "custom_field") {
            const cf = audience.customField;
            if (!cf || !isUuid(cf.fieldId) || !cf.value) {
              return Response.json(
                mode === "count" ? { count: null } : { contacts: [], customValues: {} },
              );
            }

            const [fieldRow] = await ctx.db
              .select({ id: customFields.id })
              .from(customFields)
              .where(
                and(
                  eq(customFields.id, cf.fieldId),
                  eq(customFields.accountId, ctx.accountId),
                ),
              )
              .limit(1);
            if (!fieldRow) {
              return Response.json(
                mode === "count" ? { count: 0 } : { contacts: [], customValues: {} },
              );
            }

            if (cf.operator === "contains") {
              const matching = await ctx.db
                .selectDistinct({ contactId: contactCustomValues.contactId })
                .from(contactCustomValues)
                .innerJoin(contacts, eq(contactCustomValues.contactId, contacts.id))
                .where(
                  and(
                    eq(contacts.accountId, ctx.accountId),
                    eq(contactCustomValues.customFieldId, cf.fieldId),
                    ilike(contactCustomValues.value, `%${escapeLike(cf.value)}%`),
                  ),
                );
              candidateIds = matching
                .map((r) => r.contactId)
                .filter((id) => !excludedContactIds.has(id));
            } else {
              const matchingExact = await ctx.db
                .selectDistinct({ contactId: contactCustomValues.contactId })
                .from(contactCustomValues)
                .innerJoin(contacts, eq(contactCustomValues.contactId, contacts.id))
                .where(
                  and(
                    eq(contacts.accountId, ctx.accountId),
                    eq(contactCustomValues.customFieldId, cf.fieldId),
                    sql`LOWER(COALESCE(${contactCustomValues.value}, '')) = LOWER(${cf.value})`,
                  ),
                );
              if (cf.operator === "is") {
                candidateIds = matchingExact
                  .map((r) => r.contactId)
                  .filter((id) => !excludedContactIds.has(id));
              } else {
                const blocked = new Set([
                  ...excludedContactIds,
                  ...matchingExact.map((r) => r.contactId),
                ]);
                const allAccountContacts = await ctx.db
                  .select({ id: contacts.id })
                  .from(contacts)
                  .where(eq(contacts.accountId, ctx.accountId));
                candidateIds = allAccountContacts
                  .map((r) => r.id)
                  .filter((id) => !blocked.has(id));
              }
            }
          } else if (audience.type !== "all") {
            return Response.json(
              { error: "Unsupported audience type" },
              { status: 400 },
            );
          }

          if (mode === "count") {
            if (candidateIds !== null) {
              return Response.json({ count: candidateIds.length });
            }
            const conditions = [eq(contacts.accountId, ctx.accountId)];
            if (excludedContactIds.size > 0) {
              conditions.push(notInArray(contacts.id, [...excludedContactIds]));
            }
            const [row] = await ctx.db
              .select({ value: count() })
              .from(contacts)
              .where(and(...conditions));
            return Response.json({ count: Number(row?.value ?? 0) });
          }

          // Resolve contacts for 'all' / 'tags' / 'custom_field'.
          let resolvedContacts: (typeof contacts.$inferSelect)[] = [];
          if (candidateIds === null) {
            const conditions = [eq(contacts.accountId, ctx.accountId)];
            if (excludedContactIds.size > 0) {
              conditions.push(notInArray(contacts.id, [...excludedContactIds]));
            }
            resolvedContacts = await ctx.db
              .select()
              .from(contacts)
              .where(and(...conditions));
          } else if (candidateIds.length > 0) {
            for (const idSlice of chunk(candidateIds)) {
              const rows = await ctx.db
                .select()
                .from(contacts)
                .where(
                  and(
                    eq(contacts.accountId, ctx.accountId),
                    inArray(contacts.id, idSlice),
                  ),
                );
              resolvedContacts.push(...rows);
            }
          }

          const customValues = await loadCustomValuesIndex(
            ctx.db,
            ctx.accountId,
            resolvedContacts.map((c) => c.id),
          );

          return Response.json({
            contacts: resolvedContacts.map(serializeContact),
            customValues,
          });
        } catch (err) {
          return toErrorResponse(err);
        }
      },
    },
  },
});

async function loadCustomValuesIndex(
  db: ReturnType<typeof import("@/db").getDb>,
  accountId: string,
  contactIds: string[],
): Promise<Record<string, Record<string, string>>> {
  const index: Record<string, Record<string, string>> = {};
  if (contactIds.length === 0) return index;

  for (const idSlice of chunk(contactIds)) {
    const rows = await db
      .select({
        contactId: contactCustomValues.contactId,
        customFieldId: contactCustomValues.customFieldId,
        value: contactCustomValues.value,
      })
      .from(contactCustomValues)
      .innerJoin(contacts, eq(contactCustomValues.contactId, contacts.id))
      .where(
        and(
          eq(contacts.accountId, accountId),
          inArray(contactCustomValues.contactId, idSlice),
        ),
      );

    for (const r of rows) {
      if (!index[r.contactId]) index[r.contactId] = {};
      index[r.contactId][r.customFieldId] = r.value ?? "";
    }
  }
  return index;
}
