import { createFileRoute } from "@tanstack/react-router";
import { and, asc, desc, eq, gt, ilike, isNull, or, sql, type SQL } from "drizzle-orm";
import { contacts, conversations, whatsappConfig } from "@/db/schema";
import { serializeContact, serializeConversation } from "@/db/serializers";
import { fetchContactTagsMap } from "@/db/services/contacts";
import { serializeConversationRealtime } from "@/db/services/conversations";
import { isUuid } from "@/lib/api/v1/pagination";
import { getCurrentAccount, requireRole, toErrorResponse } from "@/lib/auth/account";
import {
  configFilterSql,
  contactVisibilitySql,
  loadNumberAccess,
  readRequestedScope,
  requireNumberRole,
  resolveScope,
} from "@/lib/auth/number-access";
import { runAutomationsForTrigger } from "@/lib/automations/engine";
import { findExistingContact, isUniqueViolation } from "@/lib/contacts/dedupe";
import { publishRealtimeEvent } from "@/lib/realtime/publish";
import { runInBackground } from "@/lib/runtime-context";
import { parseInternationalPhone } from "@/lib/whatsapp/phone-utils";

const VALID_STATUSES = new Set(["open", "pending", "closed"]);

function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, "\\$&");
}

export const Route = createFileRoute("/api/conversations/")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        try {
          const ctx = await getCurrentAccount(request);
          const url = new URL(request.url);
          const status = url.searchParams.get("status")?.trim() || null;
          const assigned = url.searchParams.get("assigned")?.trim() || null;
          const requestedScope = readRequestedScope(request);
          const search = url.searchParams.get("search")?.trim() || null;
          const unreadOnly = url.searchParams.get("unreadOnly");

          const filters: SQL[] = [eq(conversations.accountId, ctx.accountId)];

          if (unreadOnly === "1" || unreadOnly === "true") {
            filters.push(gt(conversations.unreadCount, 0));
          }

          if (status) {
            if (!VALID_STATUSES.has(status)) {
              return Response.json(
                { error: "Invalid status filter" },
                { status: 400 },
              );
            }
            filters.push(eq(conversations.status, status));
          }

          if (assigned) {
            if (assigned === "unassigned") {
              filters.push(isNull(conversations.assignedAgentId));
            } else if (assigned === "me") {
              filters.push(eq(conversations.assignedAgentId, ctx.userId));
            } else if (isUuid(assigned)) {
              filters.push(eq(conversations.assignedAgentId, assigned));
            } else {
              return Response.json(
                { error: "Invalid assigned filter" },
                { status: 400 },
              );
            }
          }

          if (requestedScope && !isUuid(requestedScope)) {
            return Response.json(
              { error: "Invalid whatsappConfigId" },
              { status: 400 },
            );
          }
          // Intersect the sidebar scope with the numbers the caller may see.
          const access = await loadNumberAccess(ctx);
          const scope = resolveScope(access, requestedScope);
          const numberFilter = configFilterSql(
            conversations.whatsappConfigId,
            access,
            scope,
          );
          if (numberFilter) filters.push(numberFilter);

          if (search) {
            const pattern = `%${escapeLike(search)}%`;
            const searchFilter = or(
              ilike(contacts.name, pattern),
              ilike(contacts.phone, pattern),
              ilike(contacts.waUsername, pattern),
              ilike(conversations.lastMessageText, pattern),
            );
            if (searchFilter) filters.push(searchFilter);
          }

          const rows = await ctx.db
            .select({
              conversation: conversations,
              contact: contacts,
            })
            .from(conversations)
            .innerJoin(
              contacts,
              and(
                eq(conversations.contactId, contacts.id),
                eq(contacts.accountId, ctx.accountId),
              ),
            )
            .where(and(...filters))
            .orderBy(
              sql`${conversations.lastMessageAt} DESC NULLS LAST`,
              desc(conversations.createdAt),
            );

          const contactIds = [
            ...new Set(rows.map((row) => row.contact.id)),
          ];
          const tagsMap = await fetchContactTagsMap(
            ctx.db,
            ctx.accountId,
            contactIds,
          );

          const hydrated = rows.map((row) => ({
            ...serializeConversation(row.conversation),
            contact: {
              ...serializeContact(row.contact),
              tags: tagsMap.get(row.contact.id) ?? [],
            },
          }));

          return Response.json({ conversations: hydrated });
        } catch (err) {
          return toErrorResponse(err);
        }
      },

      POST: async ({ request }) => {
        try {
          const ctx = await requireRole(request, "agent");
          const body = (await request.json().catch(() => null)) as {
            contact_id?: unknown;
            phone?: unknown;
            name?: unknown;
            whatsapp_config_id?: unknown;
          } | null;

          if (!body || typeof body !== "object") {
            return Response.json(
              { error: "Invalid JSON body" },
              { status: 400 },
            );
          }

          const rawContactId =
            typeof body.contact_id === "string" ? body.contact_id.trim() : "";
          const rawPhone =
            typeof body.phone === "string" ? body.phone.trim() : "";
          const rawName =
            typeof body.name === "string" ? body.name.trim() : "";
          const rawConfigId =
            typeof body.whatsapp_config_id === "string"
              ? body.whatsapp_config_id.trim()
              : "";

          if (rawConfigId && !isUuid(rawConfigId)) {
            return Response.json(
              { error: "Invalid whatsapp_config_id" },
              { status: 400 },
            );
          }
          // New chats need at least "agent" on the number they start from
          // (no number given = the workspace default number).
          const sendAccess = await requireNumberRole(
            ctx,
            rawConfigId || null,
            "agent",
          );

          let contactRow: typeof contacts.$inferSelect | undefined;
          let contactCreated = false;

          if (rawContactId) {
            if (!isUuid(rawContactId)) {
              return Response.json(
                { error: "Invalid contact_id" },
                { status: 400 },
              );
            }
            const visibility = contactVisibilitySql(sendAccess, ctx.userId);
            const [found] = await ctx.db
              .select()
              .from(contacts)
              .where(
                and(
                  eq(contacts.id, rawContactId),
                  eq(contacts.accountId, ctx.accountId),
                  visibility,
                ),
              )
              .limit(1);
            if (!found) {
              return Response.json(
                { error: "Contact not found" },
                { status: 404 },
              );
            }
            contactRow = found;
          } else if (rawPhone) {
            const sanitized = parseInternationalPhone(rawPhone);
            if (!sanitized) {
              return Response.json(
                {
                  error:
                    "Phone must be an international number with a leading + and country code",
                },
                { status: 400 },
              );
            }

            const existing = await findExistingContact(
              ctx.db,
              ctx.accountId,
              rawPhone,
            );
            if (existing) {
              const [found] = await ctx.db
                .select()
                .from(contacts)
                .where(
                  and(
                    eq(contacts.id, existing.id),
                    eq(contacts.accountId, ctx.accountId),
                  ),
                )
                .limit(1);
              contactRow = found;
            } else {
              try {
                const [inserted] = await ctx.db
                  .insert(contacts)
                  .values({
                    accountId: ctx.accountId,
                    userId: ctx.userId,
                    phone: rawPhone,
                    name: rawName || rawPhone,
                  })
                  .returning();
                contactRow = inserted;
                contactCreated = true;
              } catch (err) {
                if (!isUniqueViolation(err)) throw err;
                const raced = await findExistingContact(
                  ctx.db,
                  ctx.accountId,
                  rawPhone,
                );
                if (raced) {
                  const [found] = await ctx.db
                    .select()
                    .from(contacts)
                    .where(
                      and(
                        eq(contacts.id, raced.id),
                        eq(contacts.accountId, ctx.accountId),
                      ),
                    )
                    .limit(1);
                  contactRow = found;
                }
              }
            }
          } else {
            return Response.json(
              { error: "contact_id or phone is required" },
              { status: 400 },
            );
          }

          if (!contactRow) {
            return Response.json(
              { error: "Failed to resolve contact" },
              { status: 500 },
            );
          }

          if (contactCreated) {
            const createdContactId = contactRow.id;
            runInBackground(async () => {
              await runAutomationsForTrigger({
                accountId: ctx.accountId,
                triggerType: "new_contact_created",
                contactId: createdContactId,
              });
            });
          }

          let resolvedConfigId: string | null = null;
          if (rawConfigId) {
            if (!isUuid(rawConfigId)) {
              return Response.json(
                { error: "Invalid whatsapp_config_id" },
                { status: 400 },
              );
            }
            const [cfg] = await ctx.db
              .select({ id: whatsappConfig.id })
              .from(whatsappConfig)
              .where(
                and(
                  eq(whatsappConfig.id, rawConfigId),
                  eq(whatsappConfig.accountId, ctx.accountId),
                ),
              )
              .limit(1);
            if (!cfg) {
              return Response.json(
                { error: "WhatsApp configuration not found" },
                { status: 404 },
              );
            }
            resolvedConfigId = cfg.id;
          } else {
            const [defaultCfg] = await ctx.db
              .select({ id: whatsappConfig.id })
              .from(whatsappConfig)
              .where(eq(whatsappConfig.accountId, ctx.accountId))
              .orderBy(
                desc(whatsappConfig.isDefault),
                asc(whatsappConfig.createdAt),
              )
              .limit(1);
            resolvedConfigId = defaultCfg?.id ?? null;
          }

          const findConversation = async () => {
            const [existingConv] = await ctx.db
              .select()
              .from(conversations)
              .where(
                resolvedConfigId
                  ? and(
                      eq(conversations.accountId, ctx.accountId),
                      eq(conversations.contactId, contactRow.id),
                      eq(conversations.whatsappConfigId, resolvedConfigId),
                    )
                  : and(
                      eq(conversations.accountId, ctx.accountId),
                      eq(conversations.contactId, contactRow.id),
                    ),
              )
              .orderBy(asc(conversations.createdAt))
              .limit(1);
            return existingConv;
          };

          let convRow = await findConversation();
          let conversationCreated = false;

          if (!convRow) {
            try {
              const [inserted] = await ctx.db
                .insert(conversations)
                .values({
                  accountId: ctx.accountId,
                  userId: ctx.userId,
                  contactId: contactRow.id,
                  whatsappConfigId: resolvedConfigId,
                  status: "open",
                })
                .returning();
              convRow = inserted;
              conversationCreated = true;
            } catch (err) {
              if (!isUniqueViolation(err)) throw err;
              convRow = await findConversation();
            }
          }

          if (!convRow) {
            return Response.json(
              { error: "Failed to create conversation" },
              { status: 500 },
            );
          }

          if (conversationCreated) {
            publishRealtimeEvent(ctx.accountId, {
              table: "conversations",
              eventType: "INSERT",
              new: serializeConversationRealtime(convRow),
              old: {},
            });
          }

          const tagsMap = await fetchContactTagsMap(ctx.db, ctx.accountId, [
            contactRow.id,
          ]);

          return Response.json(
            {
              conversation: {
                ...serializeConversation(convRow),
                contact: {
                  ...serializeContact(contactRow),
                  tags: tagsMap.get(contactRow.id) ?? [],
                },
              },
              created: conversationCreated,
            },
            { status: conversationCreated ? 201 : 200 },
          );
        } catch (err) {
          return toErrorResponse(err);
        }
      },
    },
  },
});
