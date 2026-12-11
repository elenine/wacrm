import { createFileRoute } from "@tanstack/react-router";
import { and, asc, eq, sql } from "drizzle-orm";
import { tags } from "@/db/schema";
import { serializeTag } from "@/db/serializers";
import { getCurrentAccount, requireRole, toErrorResponse } from "@/lib/auth/account";

const DEFAULT_TAG_COLOR = "#3b82f6";
const MAX_TAG_NAME_LENGTH = 40;

export const Route = createFileRoute("/api/tags/")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        try {
          const ctx = await getCurrentAccount(request);
          const rows = await ctx.db
            .select()
            .from(tags)
            .where(eq(tags.accountId, ctx.accountId))
            .orderBy(asc(tags.name), asc(tags.createdAt));

          return Response.json({
            tags: rows.map(serializeTag),
          });
        } catch (err) {
          return toErrorResponse(err);
        }
      },

      POST: async ({ request }) => {
        try {
          const ctx = await requireRole(request, "admin");
          const body = (await request.json().catch(() => null)) as {
            name?: unknown;
            color?: unknown;
          } | null;

          if (!body || typeof body !== "object") {
            return Response.json(
              { error: "Invalid JSON body" },
              { status: 400 },
            );
          }

          const name = typeof body.name === "string" ? body.name.trim() : "";
          if (!name) {
            return Response.json(
              { error: "Tag name is required" },
              { status: 400 },
            );
          }
          if (name.length > MAX_TAG_NAME_LENGTH) {
            return Response.json(
              {
                error: `Tag name must be ${MAX_TAG_NAME_LENGTH} characters or fewer`,
              },
              { status: 400 },
            );
          }

          const color =
            typeof body.color === "string" && body.color.trim()
              ? body.color.trim()
              : DEFAULT_TAG_COLOR;

          const [existing] = await ctx.db
            .select({ id: tags.id })
            .from(tags)
            .where(
              and(
                eq(tags.accountId, ctx.accountId),
                sql`lower(btrim(${tags.name})) = ${name.toLowerCase()}`,
              ),
            )
            .limit(1);

          if (existing) {
            return Response.json(
              { error: `Tag "${name}" already exists` },
              { status: 409 },
            );
          }

          const [created] = await ctx.db
            .insert(tags)
            .values({
              userId: ctx.userId,
              accountId: ctx.accountId,
              name,
              color,
            })
            .returning();

          return Response.json(
            { tag: serializeTag(created) },
            { status: 201 },
          );
        } catch (err) {
          return toErrorResponse(err);
        }
      },
    },
  },
});
