import { createFileRoute } from "@tanstack/react-router";
import { requireRole, toErrorResponse } from "@/lib/auth/account";
import { assertContactVisible } from "@/lib/auth/number-access";
import { addContactTagAndDispatch } from "@/lib/contacts/tag-events";
import {
  ContactTagWriteError,
  removeContactTag,
} from "@/lib/contacts/tag-write";
import { getT } from "@/lib/i18n/translate";

const t = getT("Api");

function tagWriteErrorResponse(error: ContactTagWriteError): Response {
  return Response.json({ error: error.message }, { status: error.status });
}

async function readTagId(request: Request): Promise<string | null> {
  const body = (await request.json().catch(() => null)) as {
    tag_id?: unknown;
  } | null;
  if (typeof body?.tag_id === "string" && body.tag_id.trim()) {
    return body.tag_id.trim();
  }
  const url = new URL(request.url);
  const queryId = url.searchParams.get("tag_id")?.trim();
  return queryId || null;
}

export const Route = createFileRoute("/api/contacts/$id/tags")({
  server: {
    handlers: {
      POST: async ({ request, params }) => {
        try {
          const ctx = await requireRole(request, "agent");
          await assertContactVisible(ctx, params.id);
          const contactId = params.id;
          const tagId = await readTagId(request);
          if (!tagId) {
            return Response.json(
              { error: t("contacts.tagIdRequired") },
              { status: 400 },
            );
          }

          const result = await addContactTagAndDispatch({
            db: ctx.db,
            accountId: ctx.accountId,
            contactId,
            tagId,
          });

          return Response.json({ ok: true, ...result });
        } catch (error) {
          if (error instanceof ContactTagWriteError) {
            return tagWriteErrorResponse(error);
          }
          return toErrorResponse(error);
        }
      },

      DELETE: async ({ request, params }) => {
        try {
          const ctx = await requireRole(request, "agent");
          await assertContactVisible(ctx, params.id);
          const contactId = params.id;
          const tagId = await readTagId(request);
          if (!tagId) {
            return Response.json(
              { error: t("contacts.tagIdRequired") },
              { status: 400 },
            );
          }

          await removeContactTag(ctx.db, {
            accountId: ctx.accountId,
            contactId,
            tagId,
          });

          return Response.json({ ok: true });
        } catch (error) {
          if (error instanceof ContactTagWriteError) {
            return tagWriteErrorResponse(error);
          }
          return toErrorResponse(error);
        }
      },
    },
  },
});
