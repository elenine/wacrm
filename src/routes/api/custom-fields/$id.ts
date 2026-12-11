import { createFileRoute } from "@tanstack/react-router";
import { and, eq, ne, sql } from "drizzle-orm";
import { customFields } from "@/db/schema";
import { serializeCustomField } from "@/db/serializers";
import { isUuid } from "@/lib/api/v1/pagination";
import { requireRole, toErrorResponse } from "@/lib/auth/account";

export const Route = createFileRoute("/api/custom-fields/$id")({
  server: {
    handlers: {
      PATCH: async ({ request, params }) => {
        try {
          const ctx = await requireRole(request, "admin");
          if (!isUuid(params.id)) {
            return Response.json(
              { error: "Invalid custom field id" },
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
            .from(customFields)
            .where(
              and(
                eq(customFields.id, params.id),
                eq(customFields.accountId, ctx.accountId),
              ),
            )
            .limit(1);

          if (!existing) {
            return Response.json(
              { error: "Custom field not found" },
              { status: 404 },
            );
          }

          const patch: Partial<typeof customFields.$inferInsert> = {};
          let hasUpdates = false;

          if ("field_name" in body) {
            const fieldName =
              typeof body.field_name === "string" ? body.field_name.trim() : "";
            if (!fieldName) {
              return Response.json(
                { error: "field_name cannot be empty" },
                { status: 400 },
              );
            }
            const [dup] = await ctx.db
              .select({ id: customFields.id })
              .from(customFields)
              .where(
                and(
                  eq(customFields.accountId, ctx.accountId),
                  ne(customFields.id, params.id),
                  sql`lower(btrim(${customFields.fieldName})) = ${fieldName.toLowerCase()}`,
                ),
              )
              .limit(1);

            if (dup) {
              return Response.json(
                { error: `Custom field "${fieldName}" already exists` },
                { status: 409 },
              );
            }
            patch.fieldName = fieldName;
            hasUpdates = true;
          }

          if ("field_type" in body) {
            if (typeof body.field_type !== "string" || !body.field_type.trim()) {
              return Response.json(
                { error: "field_type must be a non-empty string" },
                { status: 400 },
              );
            }
            patch.fieldType = body.field_type.trim();
            hasUpdates = true;
          }

          if ("field_options" in body) {
            if (
              body.field_options !== null &&
              (typeof body.field_options !== "object" ||
                Array.isArray(body.field_options))
            ) {
              return Response.json(
                { error: "field_options must be an object or null" },
                { status: 400 },
              );
            }
            patch.fieldOptions =
              (body.field_options as Record<string, unknown> | null) ?? null;
            hasUpdates = true;
          }

          if (!hasUpdates) {
            return Response.json({
              custom_field: serializeCustomField(existing),
            });
          }

          const [updated] = await ctx.db
            .update(customFields)
            .set(patch)
            .where(
              and(
                eq(customFields.id, params.id),
                eq(customFields.accountId, ctx.accountId),
              ),
            )
            .returning();

          return Response.json({
            custom_field: serializeCustomField(updated ?? existing),
          });
        } catch (err) {
          return toErrorResponse(err);
        }
      },

      DELETE: async ({ request, params }) => {
        try {
          const ctx = await requireRole(request, "admin");
          if (!isUuid(params.id)) {
            return Response.json(
              { error: "Invalid custom field id" },
              { status: 400 },
            );
          }

          const deleted = await ctx.db
            .delete(customFields)
            .where(
              and(
                eq(customFields.id, params.id),
                eq(customFields.accountId, ctx.accountId),
              ),
            )
            .returning({ id: customFields.id });

          if (deleted.length === 0) {
            return Response.json(
              { error: "Custom field not found" },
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
