import { createFileRoute } from "@tanstack/react-router";
import { and, asc, desc, eq } from "drizzle-orm";
import {
  contactCustomValues,
  contactNotes,
  contactTags,
  contacts,
  conversations,
  customFields,
  deals,
  pipelineStages,
  tags,
} from "@/db/schema";
import {
  serializeContact,
  serializeContactNote,
  serializeConversation,
  serializeCustomValue,
  serializeDeal,
  serializePipelineStage,
  serializeTag,
} from "@/db/serializers";
import { isUuid } from "@/lib/api/v1/pagination";
import { getCurrentAccount, requireRole, toErrorResponse } from "@/lib/auth/account";
import {
  assertContactVisible,
  contactDeletableSql,
  loadNumberAccess,
} from "@/lib/auth/number-access";
import { isUniqueViolation } from "@/lib/contacts/dedupe";
import { isPreferredLanguage } from "@/lib/language/preferred-language";
import { parseInternationalPhone } from "@/lib/whatsapp/phone-utils";

export const Route = createFileRoute("/api/contacts/$id/")({
  server: {
    handlers: {
      GET: async ({ request, params }) => {
        try {
          const ctx = await getCurrentAccount(request);
          await assertContactVisible(ctx, params.id);
          if (!isUuid(params.id)) {
            return Response.json(
              { error: "Invalid contact id" },
              { status: 400 },
            );
          }

          const [contactRow] = await ctx.db
            .select()
            .from(contacts)
            .where(
              and(
                eq(contacts.id, params.id),
                eq(contacts.accountId, ctx.accountId),
              ),
            )
            .limit(1);

          if (!contactRow) {
            return Response.json(
              { error: "Contact not found" },
              { status: 404 },
            );
          }

          const [tagRows, customValueRows, noteRows, dealRows, convRows] =
            await Promise.all([
              ctx.db
                .select({ contactTagId: contactTags.id, tag: tags })
                .from(contactTags)
                .innerJoin(tags, eq(contactTags.tagId, tags.id))
                .where(
                  and(
                    eq(contactTags.contactId, params.id),
                    eq(tags.accountId, ctx.accountId),
                  ),
                )
                .orderBy(asc(tags.name)),
              ctx.db
                .select({ value: contactCustomValues })
                .from(contactCustomValues)
                .innerJoin(
                  customFields,
                  eq(contactCustomValues.customFieldId, customFields.id),
                )
                .where(
                  and(
                    eq(contactCustomValues.contactId, params.id),
                    eq(customFields.accountId, ctx.accountId),
                  ),
                ),
              ctx.db
                .select()
                .from(contactNotes)
                .where(
                  and(
                    eq(contactNotes.contactId, params.id),
                    eq(contactNotes.accountId, ctx.accountId),
                  ),
                )
                .orderBy(desc(contactNotes.createdAt)),
              ctx.db
                .select({ deal: deals, stage: pipelineStages })
                .from(deals)
                .leftJoin(pipelineStages, eq(deals.stageId, pipelineStages.id))
                .where(
                  and(
                    eq(deals.contactId, params.id),
                    eq(deals.accountId, ctx.accountId),
                  ),
                )
                .orderBy(desc(deals.createdAt)),
              ctx.db
                .select()
                .from(conversations)
                .where(
                  and(
                    eq(conversations.contactId, params.id),
                    eq(conversations.accountId, ctx.accountId),
                  ),
                )
                .orderBy(desc(conversations.lastMessageAt)),
            ]);

          const serializedTags = tagRows.map((row) => ({
            ...serializeTag(row.tag),
            contact_tag_id: row.contactTagId,
          }));

          return Response.json({
            contact: {
              ...serializeContact(contactRow),
              tags: serializedTags,
            },
            tags: serializedTags,
            custom_values: customValueRows.map((r) =>
              serializeCustomValue(r.value),
            ),
            notes: noteRows.map(serializeContactNote),
            deals: dealRows.map((row) => ({
              ...serializeDeal(row.deal),
              stage: row.stage ? serializePipelineStage(row.stage) : undefined,
            })),
            conversations: convRows.map(serializeConversation),
          });
        } catch (err) {
          return toErrorResponse(err);
        }
      },

      PATCH: async ({ request, params }) => {
        try {
          const ctx = await requireRole(request, "agent");
          await assertContactVisible(ctx, params.id);
          if (!isUuid(params.id)) {
            return Response.json(
              { error: "Invalid contact id" },
              { status: 400 },
            );
          }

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

          const [existing] = await ctx.db
            .select()
            .from(contacts)
            .where(
              and(
                eq(contacts.id, params.id),
                eq(contacts.accountId, ctx.accountId),
              ),
            )
            .limit(1);

          if (!existing) {
            return Response.json(
              { error: "Contact not found" },
              { status: 404 },
            );
          }

          const patch: Partial<typeof contacts.$inferInsert> = {};
          let hasUpdates = false;

          if ("name" in body) {
            if (body.name !== null && typeof body.name !== "string") {
              return Response.json(
                { error: "name must be a string or null" },
                { status: 400 },
              );
            }
            patch.name = body.name?.trim() || null;
            hasUpdates = true;
          }

          if ("phone" in body) {
            if (typeof body.phone !== "string" || !body.phone.trim()) {
              return Response.json(
                { error: "phone cannot be empty" },
                { status: 400 },
              );
            }
            const trimmedPhone = body.phone.trim();
            if (
              trimmedPhone !== existing.phone &&
              !parseInternationalPhone(trimmedPhone)
            ) {
              return Response.json(
                {
                  error:
                    "Changed phone number must include a leading + and country code",
                },
                { status: 400 },
              );
            }
            patch.phone = trimmedPhone;
            hasUpdates = true;
          }

          if ("email" in body) {
            if (body.email !== null && typeof body.email !== "string") {
              return Response.json(
                { error: "email must be a string or null" },
                { status: 400 },
              );
            }
            patch.email = body.email?.trim() || null;
            hasUpdates = true;
          }

          if ("company" in body) {
            if (body.company !== null && typeof body.company !== "string") {
              return Response.json(
                { error: "company must be a string or null" },
                { status: 400 },
              );
            }
            patch.company = body.company?.trim() || null;
            hasUpdates = true;
          }

          if ("preferred_language" in body) {
            if (
              body.preferred_language !== null &&
              !isPreferredLanguage(body.preferred_language)
            ) {
              return Response.json(
                { error: "preferred_language must be en, si, ta, or null" },
                { status: 400 },
              );
            }
            patch.preferredLanguage = body.preferred_language as
              | "en"
              | "si"
              | "ta"
              | null;
            hasUpdates = true;
          }

          if (!hasUpdates) {
            return Response.json({ contact: serializeContact(existing) });
          }

          try {
            const [updated] = await ctx.db
              .update(contacts)
              .set({
                ...patch,
                updatedAt: new Date(),
              })
              .where(
                and(
                  eq(contacts.id, params.id),
                  eq(contacts.accountId, ctx.accountId),
                ),
              )
              .returning();

            return Response.json({
              contact: serializeContact(updated ?? existing),
            });
          } catch (err) {
            if (isUniqueViolation(err)) {
              return Response.json(
                { error: "A contact with this phone number already exists" },
                { status: 409 },
              );
            }
            throw err;
          }
        } catch (err) {
          return toErrorResponse(err);
        }
      },

      DELETE: async ({ request, params }) => {
        try {
          const ctx = await requireRole(request, "agent");
          await assertContactVisible(ctx, params.id);
          if (!isUuid(params.id)) {
            return Response.json(
              { error: "Invalid contact id" },
              { status: 400 },
            );
          }

          const delAccess = await loadNumberAccess(ctx);
          const deleted = await ctx.db
            .delete(contacts)
            .where(
              and(
                eq(contacts.id, params.id),
                eq(contacts.accountId, ctx.accountId),
                contactDeletableSql(delAccess, ctx.userId),
              ),
            )
            .returning({ id: contacts.id });

          if (deleted.length === 0) {
            return Response.json(
              { error: "Contact not found" },
              { status: 404 },
            );
          }

          return Response.json({ ok: true });
        } catch (err) {
          return toErrorResponse(err);
        }
      },
    },
  },
});
