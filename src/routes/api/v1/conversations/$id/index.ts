import { and, eq } from "drizzle-orm";
import { createFileRoute } from "@tanstack/react-router";
import { contacts, contactTags, conversations, tags } from "@/db/schema";
import type { ApiConversation } from "@/lib/api/v1/conversations";
import { isUuid } from "@/lib/api/v1/pagination";
import { fail, ok, toApiErrorResponse } from "@/lib/api/v1/respond";
import { requireApiKey } from "@/lib/auth/api-context";

export const Route = createFileRoute("/api/v1/conversations/$id/")({
  server: {
    handlers: {
      GET: async ({ request, params }) => {
        try {
          const ctx = await requireApiKey(request, "conversations:read");
          const { id } = params;
          if (!isUuid(id)) {
            return fail("not_found", "Conversation not found", 404);
          }

          const [row] = await ctx.db
            .select({
              conv: conversations,
              contact: contacts,
            })
            .from(conversations)
            .leftJoin(contacts, eq(contacts.id, conversations.contactId))
            .where(
              and(
                eq(conversations.id, id),
                eq(conversations.accountId, ctx.accountId),
              ),
            )
            .limit(1);

          if (!row) {
            return fail("not_found", "Conversation not found", 404);
          }

          const contactTagsList = row.contact
            ? await ctx.db
                .select({
                  id: tags.id,
                  name: tags.name,
                  color: tags.color,
                })
                .from(contactTags)
                .innerJoin(tags, eq(tags.id, contactTags.tagId))
                .where(eq(contactTags.contactId, row.contact.id))
            : [];

          const c = row.conv;
          const ct = row.contact;
          const payload: ApiConversation = {
            id: c.id,
            contact_id: c.contactId,
            status: c.status,
            assigned_agent_id: c.assignedAgentId ?? null,
            last_message_text: c.lastMessageText ?? null,
            last_message_at: c.lastMessageAt?.toISOString() ?? null,
            unread_count: c.unreadCount ?? 0,
            created_at:
              c.createdAt?.toISOString() ?? new Date(0).toISOString(),
            updated_at:
              c.updatedAt?.toISOString() ?? new Date(0).toISOString(),
            contact: ct
              ? {
                  id: ct.id,
                  phone: ct.phone,
                  name: ct.name ?? null,
                  email: ct.email ?? null,
                  company: ct.company ?? null,
                  tags: contactTagsList,
                }
              : null,
          };

          return ok(payload);
        } catch (err) {
          return toApiErrorResponse(err);
        }
      },
    },
  },
});
