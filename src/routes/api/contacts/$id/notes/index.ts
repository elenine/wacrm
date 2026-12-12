import { createFileRoute } from "@tanstack/react-router";
import { and, desc, eq } from "drizzle-orm";
import { contactNotes, contacts } from "@/db/schema";
import { serializeContactNote } from "@/db/serializers";
import { isUuid } from "@/lib/api/v1/pagination";
import { getCurrentAccount, requireRole, toErrorResponse } from "@/lib/auth/account";
import { assertContactVisible } from "@/lib/auth/number-access";

export const Route = createFileRoute("/api/contacts/$id/notes/")({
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
            .select()
            .from(contactNotes)
            .where(
              and(
                eq(contactNotes.contactId, params.id),
                eq(contactNotes.accountId, ctx.accountId),
              ),
            )
            .orderBy(desc(contactNotes.createdAt));

          return Response.json({
            notes: rows.map(serializeContactNote),
          });
        } catch (err) {
          return toErrorResponse(err);
        }
      },

      POST: async ({ request, params }) => {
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
            note_text?: unknown;
          } | null;
          const noteText =
            typeof body?.note_text === "string" ? body.note_text.trim() : "";

          if (!noteText) {
            return Response.json(
              { error: "note_text is required" },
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

          const [created] = await ctx.db
            .insert(contactNotes)
            .values({
              contactId: params.id,
              accountId: ctx.accountId,
              userId: ctx.userId,
              noteText,
            })
            .returning();

          return Response.json(
            { note: serializeContactNote(created) },
            { status: 201 },
          );
        } catch (err) {
          return toErrorResponse(err);
        }
      },
    },
  },
});
