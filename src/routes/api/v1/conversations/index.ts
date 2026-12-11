import { and, desc, eq, inArray, lt, or, type SQL } from "drizzle-orm";
import { createFileRoute } from "@tanstack/react-router";
import { contacts, contactTags, conversations, tags } from "@/db/schema";
import type { ApiConversation } from "@/lib/api/v1/conversations";
import { buildPage, isUuid, parseListParams } from "@/lib/api/v1/pagination";
import { fail, okList, toApiErrorResponse } from "@/lib/api/v1/respond";
import { requireApiKey } from "@/lib/auth/api-context";

export const Route = createFileRoute("/api/v1/conversations/")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        try {
          const ctx = await requireApiKey(request, "conversations:read");
          const { limit, cursor } = parseListParams(request);
          const url = new URL(request.url);
          const status = url.searchParams.get("status");
          const contactId = url.searchParams.get("contact_id");

          if (contactId && !isUuid(contactId)) {
            return fail(
              "bad_request",
              "'contact_id' must be a contact id (UUID)",
              400,
            );
          }

          const conditions: SQL[] = [
            eq(conversations.accountId, ctx.accountId),
          ];
          if (status) conditions.push(eq(conversations.status, status));
          if (contactId) {
            conditions.push(eq(conversations.contactId, contactId));
          }
          if (cursor) {
            const cursorDate = new Date(cursor.createdAt);
            conditions.push(
              or(
                lt(conversations.createdAt, cursorDate),
                and(
                  eq(conversations.createdAt, cursorDate),
                  lt(conversations.id, cursor.id),
                ),
              )!,
            );
          }

          const rows = await ctx.db
            .select({
              conv: conversations,
              contact: contacts,
            })
            .from(conversations)
            .leftJoin(contacts, eq(contacts.id, conversations.contactId))
            .where(and(...conditions))
            .orderBy(desc(conversations.createdAt), desc(conversations.id))
            .limit(limit + 1);

          const withCursor = rows.map((r) => ({
            ...r,
            id: r.conv.id,
            created_at:
              r.conv.createdAt?.toISOString() ?? new Date(0).toISOString(),
          }));

          const { items, nextCursor } = buildPage(withCursor, limit);

          const contactIds = [
            ...new Set(
              items
                .map((i) => i.contact?.id)
                .filter((id): id is string => Boolean(id)),
            ),
          ];

          const tagsByContact = new Map<
            string,
            { id: string; name: string; color: string }[]
          >();
          if (contactIds.length > 0) {
            const joinRows = await ctx.db
              .select({
                contactId: contactTags.contactId,
                tagId: tags.id,
                tagName: tags.name,
                tagColor: tags.color,
              })
              .from(contactTags)
              .innerJoin(tags, eq(tags.id, contactTags.tagId))
              .where(inArray(contactTags.contactId, contactIds));

            for (const j of joinRows) {
              const list = tagsByContact.get(j.contactId) ?? [];
              list.push({ id: j.tagId, name: j.tagName, color: j.tagColor });
              tagsByContact.set(j.contactId, list);
            }
          }

          const serialized: ApiConversation[] = items.map((item) => {
            const c = item.conv;
            const ct = item.contact;
            return {
              id: c.id,
              contact_id: c.contactId,
              status: c.status,
              assigned_agent_id: c.assignedAgentId ?? null,
              last_message_text: c.lastMessageText ?? null,
              last_message_at: c.lastMessageAt?.toISOString() ?? null,
              unread_count: c.unreadCount ?? 0,
              created_at: item.created_at,
              updated_at:
                c.updatedAt?.toISOString() ?? new Date(0).toISOString(),
              contact: ct
                ? {
                    id: ct.id,
                    phone: ct.phone,
                    name: ct.name ?? null,
                    email: ct.email ?? null,
                    company: ct.company ?? null,
                    tags: tagsByContact.get(ct.id) ?? [],
                  }
                : null,
            };
          });

          return okList(serialized, nextCursor);
        } catch (err) {
          return toApiErrorResponse(err);
        }
      },
    },
  },
});
