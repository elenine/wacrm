import { createFileRoute } from "@tanstack/react-router";
import { and, eq, inArray } from "drizzle-orm";
import { contactCustomValues, contacts, customFields } from "@/db/schema";
import { serializeCustomValue } from "@/db/serializers";
import { isUuid } from "@/lib/api/v1/pagination";
import { getCurrentAccount, requireRole, toErrorResponse } from "@/lib/auth/account";
import { assertContactVisible } from "@/lib/auth/number-access";

export const Route = createFileRoute("/api/contacts/$id/custom-values/")({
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

          const [contact] = await ctx.db
            .select({ id: contacts.id })
            .from(contacts)
            .where(
              and(
                eq(contacts.id, params.id),
                eq(contacts.accountId, ctx.accountId),
              ),
            )
            .limit(1);

          if (!contact) {
            return Response.json(
              { error: "Contact not found" },
              { status: 404 },
            );
          }

          const rows = await ctx.db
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
            );

          return Response.json({
            custom_values: rows.map((r) => serializeCustomValue(r.value)),
          });
        } catch (err) {
          return toErrorResponse(err);
        }
      },

      PUT: async ({ request, params }) => {
        try {
          const ctx = await requireRole(request, "agent");
          await assertContactVisible(ctx, params.id);
          if (!isUuid(params.id)) {
            return Response.json(
              { error: "Invalid contact id" },
              { status: 400 },
            );
          }

          const body = (await request.json().catch(() => null)) as {
            values?: unknown;
          } | null;

          if (!body || typeof body !== "object" || body.values === undefined) {
            return Response.json(
              { error: "values is required" },
              { status: 400 },
            );
          }

          const entries: Array<{ fieldId: string; value: string }> = [];
          if (Array.isArray(body.values)) {
            for (const item of body.values) {
              if (!item || typeof item !== "object" || Array.isArray(item)) {
                return Response.json(
                  { error: "Invalid custom value entry" },
                  { status: 400 },
                );
              }
              const rec = item as {
                custom_field_id?: unknown;
                value?: unknown;
              };
              if (
                typeof rec.custom_field_id !== "string" ||
                !isUuid(rec.custom_field_id)
              ) {
                return Response.json(
                  { error: "Each custom_field_id must be a valid UUID" },
                  { status: 400 },
                );
              }
              if (
                rec.value !== null &&
                rec.value !== undefined &&
                typeof rec.value !== "string"
              ) {
                return Response.json(
                  { error: "Each value must be a string or null" },
                  { status: 400 },
                );
              }
              entries.push({
                fieldId: rec.custom_field_id,
                value: typeof rec.value === "string" ? rec.value.trim() : "",
              });
            }
          } else if (
            body.values &&
            typeof body.values === "object" &&
            !Array.isArray(body.values)
          ) {
            for (const [fieldId, rawVal] of Object.entries(
              body.values as Record<string, unknown>,
            )) {
              if (!isUuid(fieldId)) {
                return Response.json(
                  { error: "Each custom field key must be a valid UUID" },
                  { status: 400 },
                );
              }
              if (
                rawVal !== null &&
                rawVal !== undefined &&
                typeof rawVal !== "string"
              ) {
                return Response.json(
                  { error: "Each value must be a string or null" },
                  { status: 400 },
                );
              }
              entries.push({
                fieldId,
                value: typeof rawVal === "string" ? rawVal.trim() : "",
              });
            }
          } else {
            return Response.json(
              { error: "values must be a map or array" },
              { status: 400 },
            );
          }

          const [contact] = await ctx.db
            .select({ id: contacts.id })
            .from(contacts)
            .where(
              and(
                eq(contacts.id, params.id),
                eq(contacts.accountId, ctx.accountId),
              ),
            )
            .limit(1);

          if (!contact) {
            return Response.json(
              { error: "Contact not found" },
              { status: 404 },
            );
          }

          const fieldIds = [...new Set(entries.map((e) => e.fieldId))];
          if (fieldIds.length > 0) {
            const ownedFields = await ctx.db
              .select({ id: customFields.id })
              .from(customFields)
              .where(
                and(
                  eq(customFields.accountId, ctx.accountId),
                  inArray(customFields.id, fieldIds),
                ),
              );

            if (ownedFields.length !== fieldIds.length) {
              return Response.json(
                { error: "One or more custom fields were not found" },
                { status: 404 },
              );
            }
          }

          const upserts: Array<{
            contactId: string;
            customFieldId: string;
            value: string;
          }> = [];
          const clearedIds: string[] = [];

          for (const entry of entries) {
            if (entry.value) {
              upserts.push({
                contactId: params.id,
                customFieldId: entry.fieldId,
                value: entry.value,
              });
            } else {
              clearedIds.push(entry.fieldId);
            }
          }

          await ctx.db.transaction(async (tx) => {
            for (const row of upserts) {
              await tx
                .insert(contactCustomValues)
                .values(row)
                .onConflictDoUpdate({
                  target: [
                    contactCustomValues.contactId,
                    contactCustomValues.customFieldId,
                  ],
                  set: { value: row.value },
                });
            }

            if (clearedIds.length > 0) {
              await tx
                .delete(contactCustomValues)
                .where(
                  and(
                    eq(contactCustomValues.contactId, params.id),
                    inArray(contactCustomValues.customFieldId, clearedIds),
                  ),
                );
            }
          });

          const rows = await ctx.db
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
            );

          return Response.json({
            custom_values: rows.map((r) => serializeCustomValue(r.value)),
          });
        } catch (err) {
          return toErrorResponse(err);
        }
      },
    },
  },
});
