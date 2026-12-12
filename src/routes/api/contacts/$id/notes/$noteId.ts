import { createFileRoute } from "@tanstack/react-router";
import { and, eq } from "drizzle-orm";
import { contactNotes } from "@/db/schema";
import { isUuid } from "@/lib/api/v1/pagination";
import { requireRole, toErrorResponse } from "@/lib/auth/account";
import { assertContactVisible } from "@/lib/auth/number-access";

export const Route = createFileRoute("/api/contacts/$id/notes/$noteId")({
  server: {
    handlers: {
      DELETE: async ({ request, params }) => {
        try {
          const ctx = await requireRole(request, "agent");
          await assertContactVisible(ctx, params.id);
          if (!isUuid(params.id) || !isUuid(params.noteId)) {
            return Response.json(
              { error: "Invalid contact or note id" },
              { status: 400 },
            );
          }

          const deleted = await ctx.db
            .delete(contactNotes)
            .where(
              and(
                eq(contactNotes.id, params.noteId),
                eq(contactNotes.contactId, params.id),
                eq(contactNotes.accountId, ctx.accountId),
              ),
            )
            .returning({ id: contactNotes.id });

          if (deleted.length === 0) {
            return Response.json({ error: "Note not found" }, { status: 404 });
          }

          return Response.json({ ok: true });
        } catch (err) {
          return toErrorResponse(err);
        }
      },
    },
  },
});
