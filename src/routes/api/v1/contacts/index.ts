import { and, desc, eq, exists, ilike, lt, or, sql, type SQL } from "drizzle-orm";
import { createFileRoute } from "@tanstack/react-router";
import { contacts, contactTags } from "@/db/schema";
import {
  addContactTags,
  ContactError,
  findOrCreateContact,
  getContactById,
  hydrateApiContacts,
  resolveAuditUserId,
  setContactTags,
} from "@/lib/api/v1/contacts";
import { buildPage, isUuid, parseListParams } from "@/lib/api/v1/pagination";
import { fail, ok, okList, toApiErrorResponse } from "@/lib/api/v1/respond";
import { requireApiKey } from "@/lib/auth/api-context";
import {
  phoneSearchDigits,
  sanitizeContactSearch,
} from "@/lib/contacts/search-filter";

export const Route = createFileRoute("/api/v1/contacts/")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        try {
          const ctx = await requireApiKey(request, "contacts:read");
          const { limit, cursor } = parseListParams(request);
          const url = new URL(request.url);
          const rawSearch = url.searchParams.get("search") ?? "";
          const tag = url.searchParams.get("tag");

          if (tag && !isUuid(tag)) {
            return fail("bad_request", "'tag' must be a tag id (UUID)", 400);
          }

          const conditions: SQL[] = [eq(contacts.accountId, ctx.accountId)];

          const search = sanitizeContactSearch(rawSearch);
          if (search) {
            const escaped = search.replace(/[%_\\]/g, "\\$&");
            const digits = phoneSearchDigits(rawSearch);
            const searchConds: SQL[] = [ilike(contacts.name, `%${escaped}%`)];
            if (digits) {
              searchConds.push(ilike(contacts.phone, `%${digits}%`));
            } else if (/\d/.test(search)) {
              searchConds.push(ilike(contacts.phone, `%${escaped}%`));
            }
            conditions.push(or(...searchConds)!);
          }

          if (tag) {
            conditions.push(
              exists(
                ctx.db
                  .select({ one: sql`1` })
                  .from(contactTags)
                  .where(
                    and(
                      eq(contactTags.contactId, contacts.id),
                      eq(contactTags.tagId, tag),
                    ),
                  ),
              ),
            );
          }

          if (cursor) {
            const cursorDate = new Date(cursor.createdAt);
            conditions.push(
              or(
                lt(contacts.createdAt, cursorDate),
                and(
                  eq(contacts.createdAt, cursorDate),
                  lt(contacts.id, cursor.id),
                ),
              )!,
            );
          }

          const rows = await ctx.db
            .select()
            .from(contacts)
            .where(and(...conditions))
            .orderBy(desc(contacts.createdAt), desc(contacts.id))
            .limit(limit + 1);

          const withCursorFields = rows.map((r) => ({
            row: r,
            id: r.id,
            created_at: r.createdAt?.toISOString() ?? new Date(0).toISOString(),
          }));

          const { items, nextCursor } = buildPage(withCursorFields, limit);
          const hydrated = await hydrateApiContacts(
            ctx.db,
            items.map((i) => i.row),
          );

          return okList(hydrated, nextCursor);
        } catch (err) {
          return toApiErrorResponse(err);
        }
      },

      POST: async ({ request }) => {
        try {
          const ctx = await requireApiKey(request, "contacts:write");

          const body = (await request.json().catch(() => null)) as Record<
            string,
            unknown
          > | null;
          if (!body || typeof body !== "object") {
            return fail(
              "bad_request",
              "Request body must be a JSON object",
              400,
            );
          }

          const phone =
            typeof body.phone === "string" ? body.phone.trim() : "";
          if (!phone) {
            return fail("bad_request", "'phone' is required", 400);
          }

          const auditUserId = await resolveAuditUserId(ctx.db, ctx.accountId);

          const { id, created } = await findOrCreateContact(
            ctx.db,
            ctx.accountId,
            auditUserId,
            {
              phone,
              name: typeof body.name === "string" ? body.name : undefined,
              email: typeof body.email === "string" ? body.email : undefined,
              company:
                typeof body.company === "string" ? body.company : undefined,
            },
          );

          if (Array.isArray(body.tags)) {
            const applyTags = created ? setContactTags : addContactTags;
            await applyTags(
              ctx.db,
              ctx.accountId,
              auditUserId,
              id,
              body.tags.filter((t): t is string => typeof t === "string"),
            );
          }

          const contact = await getContactById(ctx.db, ctx.accountId, id);
          return ok(contact, created ? 201 : 200);
        } catch (err) {
          if (err instanceof ContactError) {
            return fail(
              err.status === 400 ? "bad_request" : "internal",
              err.message,
              err.status,
            );
          }
          return toApiErrorResponse(err);
        }
      },
    },
  },
});
