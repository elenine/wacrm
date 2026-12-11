import { desc, eq } from "drizzle-orm";
import { createFileRoute } from "@tanstack/react-router";
import { quickReplies } from "@/db/schema";
import { serializeQuickReply } from "@/db/serializers";
import {
  getCurrentAccount,
  requireRole,
  toErrorResponse,
} from "@/lib/auth/account";
import { validateInteractivePayload } from "@/lib/whatsapp/interactive";
import { getT } from "@/lib/i18n/translate";

const t = getT("Api");

export const Route = createFileRoute("/api/quick-replies/")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        try {
          const { db, accountId } = await getCurrentAccount(request);
          const rows = await db
            .select()
            .from(quickReplies)
            .where(eq(quickReplies.accountId, accountId))
            .orderBy(desc(quickReplies.createdAt));

          return Response.json({
            quick_replies: rows.map(serializeQuickReply),
          });
        } catch (err) {
          return toErrorResponse(err);
        }
      },

      POST: async ({ request }) => {
        try {
          const { db, accountId, userId } = await requireRole(request, "agent");

          const body = (await request.json().catch(() => null)) as Record<
            string,
            unknown
          > | null;
          if (!body || typeof body !== "object") {
            return Response.json(
              { error: t("common.invalidJson") },
              { status: 400 },
            );
          }

          const title = typeof body.title === "string" ? body.title.trim() : "";
          const kind = body.kind === "interactive" ? "interactive" : "text";
          if (!title) {
            return Response.json(
              { error: t("quickReplies.titleRequired") },
              { status: 400 },
            );
          }

          let contentText: string | null = null;
          let interactivePayload: unknown = null;

          if (kind === "interactive") {
            const result = validateInteractivePayload(body.interactive_payload);
            if (!result.ok) {
              return Response.json({ error: result.error }, { status: 400 });
            }
            interactivePayload = body.interactive_payload;
          } else {
            const text =
              typeof body.content_text === "string" ? body.content_text : "";
            if (!text.trim()) {
              return Response.json(
                { error: t("quickReplies.contentTextRequired") },
                { status: 400 },
              );
            }
            contentText = text;
          }

          const [created] = await db
            .insert(quickReplies)
            .values({
              accountId,
              userId,
              title,
              kind,
              contentText,
              interactivePayload,
            })
            .returning();

          if (!created) {
            return Response.json(
              { error: t("common.insertFailed") },
              { status: 500 },
            );
          }

          return Response.json(
            { quick_reply: serializeQuickReply(created) },
            { status: 201 },
          );
        } catch (err) {
          return toErrorResponse(err);
        }
      },
    },
  },
});
