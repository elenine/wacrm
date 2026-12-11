import { createFileRoute } from "@tanstack/react-router";
import { and, asc, eq, sql } from "drizzle-orm";
import { customFields } from "@/db/schema";
import { serializeCustomField } from "@/db/serializers";
import { getCurrentAccount, requireRole, toErrorResponse } from "@/lib/auth/account";

export const Route = createFileRoute("/api/custom-fields/")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        try {
          const ctx = await getCurrentAccount(request);
          const rows = await ctx.db
            .select()
            .from(customFields)
            .where(eq(customFields.accountId, ctx.accountId))
            .orderBy(asc(customFields.fieldName), asc(customFields.createdAt));

          return Response.json({
            custom_fields: rows.map(serializeCustomField),
          });
        } catch (err) {
          return toErrorResponse(err);
        }
      },

      POST: async ({ request }) => {
        try {
          const ctx = await requireRole(request, "admin");
          const body = (await request.json().catch(() => null)) as {
            field_name?: unknown;
            field_type?: unknown;
            field_options?: unknown;
          } | null;

          if (!body || typeof body !== "object") {
            return Response.json(
              { error: "Invalid JSON body" },
              { status: 400 },
            );
          }

          const fieldName =
            typeof body.field_name === "string" ? body.field_name.trim() : "";
          if (!fieldName) {
            return Response.json(
              { error: "field_name is required" },
              { status: 400 },
            );
          }

          const fieldType =
            typeof body.field_type === "string" && body.field_type.trim()
              ? body.field_type.trim()
              : "text";

          let fieldOptions: Record<string, unknown> | null = null;
          if (
            body.field_options !== undefined &&
            body.field_options !== null
          ) {
            if (
              typeof body.field_options !== "object" ||
              Array.isArray(body.field_options)
            ) {
              return Response.json(
                { error: "field_options must be an object" },
                { status: 400 },
              );
            }
            fieldOptions = body.field_options as Record<string, unknown>;
          }

          const [existing] = await ctx.db
            .select({ id: customFields.id })
            .from(customFields)
            .where(
              and(
                eq(customFields.accountId, ctx.accountId),
                sql`lower(btrim(${customFields.fieldName})) = ${fieldName.toLowerCase()}`,
              ),
            )
            .limit(1);

          if (existing) {
            return Response.json(
              { error: `Custom field "${fieldName}" already exists` },
              { status: 409 },
            );
          }

          const [created] = await ctx.db
            .insert(customFields)
            .values({
              userId: ctx.userId,
              accountId: ctx.accountId,
              fieldName,
              fieldType,
              fieldOptions,
            })
            .returning();

          return Response.json(
            { custom_field: serializeCustomField(created) },
            { status: 201 },
          );
        } catch (err) {
          return toErrorResponse(err);
        }
      },
    },
  },
});
