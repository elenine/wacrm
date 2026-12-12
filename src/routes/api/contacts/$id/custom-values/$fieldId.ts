import { createFileRoute } from "@tanstack/react-router";
import { and, eq } from "drizzle-orm";
import { contactCustomValues, contacts, customFields } from "@/db/schema";
import { isUuid } from "@/lib/api/v1/pagination";
import { requireRole, toErrorResponse } from "@/lib/auth/account";
import { assertContactVisible } from "@/lib/auth/number-access";

export const Route = createFileRoute("/api/contacts/$id/custom-values/$fieldId")(
  {
    server: {
      handlers: {
        DELETE: async ({ request, params }) => {
          try {
            const ctx = await requireRole(request, "agent");
            await assertContactVisible(ctx, params.id);
            if (!isUuid(params.id) || !isUuid(params.fieldId)) {
              return Response.json(
                { error: "Invalid contact or custom field id" },
                { status: 400 },
              );
            }

            const [[contact], [field]] = await Promise.all([
              ctx.db
                .select({ id: contacts.id })
                .from(contacts)
                .where(
                  and(
                    eq(contacts.id, params.id),
                    eq(contacts.accountId, ctx.accountId),
                  ),
                )
                .limit(1),
              ctx.db
                .select({ id: customFields.id })
                .from(customFields)
                .where(
                  and(
                    eq(customFields.id, params.fieldId),
                    eq(customFields.accountId, ctx.accountId),
                  ),
                )
                .limit(1),
            ]);

            if (!contact) {
              return Response.json(
                { error: "Contact not found" },
                { status: 404 },
              );
            }
            if (!field) {
              return Response.json(
                { error: "Custom field not found" },
                { status: 404 },
              );
            }

            await ctx.db
              .delete(contactCustomValues)
              .where(
                and(
                  eq(contactCustomValues.contactId, params.id),
                  eq(contactCustomValues.customFieldId, params.fieldId),
                ),
              );

            return Response.json({ ok: true });
          } catch (err) {
            return toErrorResponse(err);
          }
        },
      },
    },
  },
);
