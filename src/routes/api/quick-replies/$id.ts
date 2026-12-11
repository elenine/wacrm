import { and, eq } from "drizzle-orm";
import { createFileRoute } from "@tanstack/react-router";
import { quickReplies } from "@/db/schema";
import { isUuid } from "@/lib/api/v1/pagination";
import { requireRole, toErrorResponse } from "@/lib/auth/account";
import { getT } from "@/lib/i18n/translate";
import {
  resolveQuickReplyPatch,
  type QuickReplyKind,
  type StoredQuickReply,
} from "@/lib/quick-replies/patch";

const t = getT("Api");

function notFound() {
  return Response.json({ error: t("common.notFound") }, { status: 404 });
}

export const Route = createFileRoute("/api/quick-replies/$id")({
  server: {
    handlers: {
      PATCH: async ({ request, params }) => {
        try {
          const { db, accountId } = await requireRole(request, "agent");
          const { id } = params;

          const body = (await request.json().catch(() => null)) as Record<
            string,
            unknown
          > | null;
          if (!body || typeof body !== "object" || Array.isArray(body)) {
            return Response.json(
              { error: t("common.invalidJson") },
              { status: 400 },
            );
          }
          if (!isUuid(id)) return notFound();

          const [stored] = await db
            .select({
              kind: quickReplies.kind,
              contentText: quickReplies.contentText,
              interactivePayload: quickReplies.interactivePayload,
            })
            .from(quickReplies)
            .where(
              and(eq(quickReplies.id, id), eq(quickReplies.accountId, accountId)),
            )
            .limit(1);

          if (!stored) return notFound();

          const storedShape: StoredQuickReply = {
            kind: stored.kind as QuickReplyKind,
            content_text: stored.contentText ?? null,
            interactive_payload: stored.interactivePayload ?? null,
          };

          const patch = resolveQuickReplyPatch(body, storedShape);
          if (!patch.ok) {
            return Response.json({ error: patch.error }, { status: 400 });
          }

          if (Object.keys(patch.update).length === 0) {
            return Response.json({ ok: true });
          }

          const dbPatch: Partial<typeof quickReplies.$inferInsert> = {
            updatedAt: new Date(),
          };
          if ("title" in patch.update) {
            dbPatch.title = patch.update.title as string;
          }
          if ("kind" in patch.update) {
            dbPatch.kind = patch.update.kind as string;
          }
          if ("content_text" in patch.update) {
            dbPatch.contentText = (patch.update.content_text as string | null) ?? null;
          }
          if ("interactive_payload" in patch.update) {
            dbPatch.interactivePayload = patch.update.interactive_payload ?? null;
          }

          await db
            .update(quickReplies)
            .set(dbPatch)
            .where(
              and(eq(quickReplies.id, id), eq(quickReplies.accountId, accountId)),
            );

          return Response.json({ ok: true });
        } catch (err) {
          return toErrorResponse(err);
        }
      },

      DELETE: async ({ request, params }) => {
        try {
          const { db, accountId } = await requireRole(request, "agent");
          const { id } = params;

          if (!isUuid(id)) return notFound();

          const deleted = await db
            .delete(quickReplies)
            .where(
              and(eq(quickReplies.id, id), eq(quickReplies.accountId, accountId)),
            )
            .returning({ id: quickReplies.id });

          if (deleted.length === 0) return notFound();
          return Response.json({ ok: true });
        } catch (err) {
          return toErrorResponse(err);
        }
      },
    },
  },
});
