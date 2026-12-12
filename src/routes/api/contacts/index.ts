import { createFileRoute } from "@tanstack/react-router";
import { and, count, desc, eq, ilike, inArray, or, type SQL } from "drizzle-orm";
import { contacts } from "@/db/schema";
import { serializeContact } from "@/db/serializers";
import { fetchContactTagsMap, filterContactsByTags } from "@/db/services/contacts";
import { isUuid } from "@/lib/api/v1/pagination";
import { getCurrentAccount, requireRole, toErrorResponse } from "@/lib/auth/account";
import {
  contactDeletableSql,
  contactVisibilityAliasSql,
  contactVisibilitySql,
  loadNumberAccess,
} from "@/lib/auth/number-access";
import { runAutomationsForTrigger } from "@/lib/automations/engine";
import {
  findExistingContact,
  isExactMatch,
  isUniqueViolation,
} from "@/lib/contacts/dedupe";
import { phoneSearchDigits } from "@/lib/contacts/search-filter";
import { addContactTagAndDispatch } from "@/lib/contacts/tag-events";
import { ContactTagWriteError } from "@/lib/contacts/tag-write";
import { isPreferredLanguage } from "@/lib/language/preferred-language";
import { runInBackground } from "@/lib/runtime-context";
import { parseInternationalPhone } from "@/lib/whatsapp/phone-utils";

const DEFAULT_PAGE_SIZE = 25;
const MAX_PAGE_SIZE = 500;
const MAX_BULK_DELETE = 500;

function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, "\\$&");
}

function parseTagIdsParam(url: URL): string[] | null {
  const rawList = url.searchParams.getAll("tagIds");
  if (rawList.length === 0) return [];
  const ids = rawList
    .flatMap((entry) => entry.split(","))
    .map((s) => s.trim())
    .filter(Boolean);
  for (const id of ids) {
    if (!isUuid(id)) return null;
  }
  return [...new Set(ids)];
}

export const Route = createFileRoute("/api/contacts/")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        try {
          const ctx = await getCurrentAccount(request);
          const url = new URL(request.url);
          const search = url.searchParams.get("search")?.trim() || null;

          const tagIds = parseTagIdsParam(url);
          if (tagIds === null) {
            return Response.json(
              { error: "Invalid tagIds parameter" },
              { status: 400 },
            );
          }

          const rawPage = Number(url.searchParams.get("page"));
          const page =
            Number.isFinite(rawPage) && rawPage >= 0
              ? Math.floor(rawPage)
              : 0;

          const rawSize = Number(
            url.searchParams.get("pageSize") ?? url.searchParams.get("limit"),
          );
          const pageSize =
            Number.isFinite(rawSize) && rawSize > 0
              ? Math.min(Math.floor(rawSize), MAX_PAGE_SIZE)
              : DEFAULT_PAGE_SIZE;

          const offset = page * pageSize;
          // Members only see contacts with a conversation on their numbers.
          const access = await loadNumberAccess(ctx);

          if (tagIds.length > 0) {
            const { contacts: rows, totalCount } = await filterContactsByTags(
              ctx.db,
              {
                accountId: ctx.accountId,
                tagIds,
                search,
                limit: pageSize,
                offset,
                extraWhere: contactVisibilityAliasSql(access, ctx.userId, "c"),
              },
            );

            const tagsMap = await fetchContactTagsMap(
              ctx.db,
              ctx.accountId,
              rows.map((r) => r.id),
            );

            const hydrated = rows.map((c) => ({
              id: c.id,
              user_id: c.user_id,
              account_id: c.account_id,
              phone: c.phone,
              phone_normalized: c.phone_normalized ?? undefined,
              wa_user_id: c.wa_user_id ?? null,
              wa_parent_user_id: c.wa_parent_user_id ?? null,
              wa_username: c.wa_username ?? null,
              name: c.name ?? undefined,
              email: c.email ?? undefined,
              company: c.company ?? undefined,
              avatar_url: c.avatar_url ?? undefined,
              preferred_language: c.preferred_language ?? null,
              language_prompted_at: c.language_prompted_at ?? null,
              created_at: c.created_at ?? new Date(0).toISOString(),
              updated_at: c.updated_at ?? new Date(0).toISOString(),
              tags: tagsMap.get(c.id) ?? [],
            }));

            return Response.json({
              contacts: hydrated,
              totalCount,
              page,
              pageSize,
            });
          }

          const filters: SQL[] = [eq(contacts.accountId, ctx.accountId)];
          const visibility = contactVisibilitySql(access, ctx.userId);
          if (visibility) filters.push(visibility);
          if (search) {
            const pattern = `%${escapeLike(search)}%`;
            const digits = phoneSearchDigits(search);
            const searchOr = digits
              ? or(
                  ilike(contacts.name, pattern),
                  ilike(contacts.phone, pattern),
                  ilike(contacts.phoneNormalized, `%${digits}%`),
                  ilike(contacts.email, pattern),
                  ilike(contacts.company, pattern),
                )
              : or(
                  ilike(contacts.name, pattern),
                  ilike(contacts.phone, pattern),
                  ilike(contacts.email, pattern),
                  ilike(contacts.company, pattern),
                );
            if (searchOr) filters.push(searchOr);
          }

          const whereExpr = and(...filters);

          const [[countRow], rows] = await Promise.all([
            ctx.db
              .select({ total: count() })
              .from(contacts)
              .where(whereExpr),
            ctx.db
              .select()
              .from(contacts)
              .where(whereExpr)
              .orderBy(desc(contacts.createdAt), desc(contacts.id))
              .limit(pageSize)
              .offset(offset),
          ]);

          const totalCount = Number(countRow?.total ?? 0);
          const tagsMap = await fetchContactTagsMap(
            ctx.db,
            ctx.accountId,
            rows.map((r) => r.id),
          );

          const hydrated = rows.map((row) => ({
            ...serializeContact(row),
            tags: tagsMap.get(row.id) ?? [],
          }));

          return Response.json({
            contacts: hydrated,
            totalCount,
            page,
            pageSize,
          });
        } catch (err) {
          return toErrorResponse(err);
        }
      },

      POST: async ({ request }) => {
        try {
          const ctx = await requireRole(request, "agent");
          const body = (await request.json().catch(() => null)) as Record<
            string,
            unknown
          > | null;

          if (!body || typeof body !== "object" || Array.isArray(body)) {
            return Response.json(
              { error: "Invalid JSON body" },
              { status: 400 },
            );
          }

          const phone =
            typeof body.phone === "string" ? body.phone.trim() : "";
          if (!phone) {
            return Response.json(
              { error: "phone is required" },
              { status: 400 },
            );
          }
          if (!parseInternationalPhone(phone)) {
            return Response.json(
              {
                error:
                  "Phone number must include a leading + and country code (e.g. +14155550123)",
              },
              { status: 400 },
            );
          }

          let preferredLanguage: "en" | "si" | "ta" | null = null;
          if ("preferred_language" in body && body.preferred_language !== null) {
            if (!isPreferredLanguage(body.preferred_language)) {
              return Response.json(
                { error: "preferred_language must be en, si, ta, or null" },
                { status: 400 },
              );
            }
            preferredLanguage = body.preferred_language;
          }

          const tagIds: string[] = [];
          if ("tag_ids" in body && body.tag_ids !== undefined) {
            if (!Array.isArray(body.tag_ids)) {
              return Response.json(
                { error: "tag_ids must be an array of UUIDs" },
                { status: 400 },
              );
            }
            for (const rawId of body.tag_ids) {
              if (typeof rawId !== "string" || !isUuid(rawId)) {
                return Response.json(
                  { error: "Each tag_id must be a valid UUID" },
                  { status: 400 },
                );
              }
              if (!tagIds.includes(rawId)) tagIds.push(rawId);
            }
          }

          const existing = await findExistingContact(
            ctx.db,
            ctx.accountId,
            phone,
          );
          if (existing && isExactMatch(existing, phone)) {
            return Response.json(
              {
                error: "A contact with this phone number already exists",
                existing_contact: existing,
              },
              { status: 409 },
            );
          }

          const name =
            typeof body.name === "string" && body.name.trim()
              ? body.name.trim()
              : null;
          const email =
            typeof body.email === "string" && body.email.trim()
              ? body.email.trim()
              : null;
          const company =
            typeof body.company === "string" && body.company.trim()
              ? body.company.trim()
              : null;

          let created: typeof contacts.$inferSelect;
          try {
            const [inserted] = await ctx.db
              .insert(contacts)
              .values({
                userId: ctx.userId,
                accountId: ctx.accountId,
                phone,
                name,
                email,
                company,
                preferredLanguage,
              })
              .returning();
            created = inserted;
          } catch (err) {
            if (isUniqueViolation(err)) {
              const dup = await findExistingContact(
                ctx.db,
                ctx.accountId,
                phone,
              );
              return Response.json(
                {
                  error: "A contact with this phone number already exists",
                  existing_contact: dup ?? undefined,
                },
                { status: 409 },
              );
            }
            throw err;
          }

          for (const tagId of tagIds) {
            try {
              await addContactTagAndDispatch({
                db: ctx.db,
                accountId: ctx.accountId,
                contactId: created.id,
                tagId,
              });
            } catch (err) {
              if (err instanceof ContactTagWriteError) {
                return Response.json(
                  { error: err.message },
                  { status: err.status },
                );
              }
              throw err;
            }
          }

          runInBackground(async () => {
            await runAutomationsForTrigger({
              accountId: ctx.accountId,
              triggerType: "new_contact_created",
              contactId: created.id,
            });
          });

          const tagsMap = await fetchContactTagsMap(ctx.db, ctx.accountId, [
            created.id,
          ]);

          return Response.json(
            {
              contact: {
                ...serializeContact(created),
                tags: tagsMap.get(created.id) ?? [],
              },
            },
            { status: 201 },
          );
        } catch (err) {
          return toErrorResponse(err);
        }
      },

      DELETE: async ({ request }) => {
        try {
          const ctx = await requireRole(request, "agent");
          const body = (await request.json().catch(() => null)) as {
            ids?: unknown;
          } | null;

          if (!body || !Array.isArray(body.ids) || body.ids.length === 0) {
            return Response.json(
              { error: "ids must be a non-empty array of UUIDs" },
              { status: 400 },
            );
          }

          if (body.ids.length > MAX_BULK_DELETE) {
            return Response.json(
              { error: `Cannot delete more than ${MAX_BULK_DELETE} contacts at once` },
              { status: 400 },
            );
          }

          const ids: string[] = [];
          for (const id of body.ids) {
            if (typeof id !== "string" || !isUuid(id)) {
              return Response.json(
                { error: "Every id must be a valid UUID" },
                { status: 400 },
              );
            }
            if (!ids.includes(id)) ids.push(id);
          }

          const delAccess = await loadNumberAccess(ctx);
          const deleted = await ctx.db
            .delete(contacts)
            .where(
              and(
                eq(contacts.accountId, ctx.accountId),
                inArray(contacts.id, ids),
                contactDeletableSql(delAccess, ctx.userId),
              ),
            )
            .returning({ id: contacts.id });

          return Response.json({ ok: true, deleted: deleted.length });
        } catch (err) {
          return toErrorResponse(err);
        }
      },
    },
  },
});
