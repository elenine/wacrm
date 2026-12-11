import { and, eq } from "drizzle-orm";
import { createFileRoute } from "@tanstack/react-router";
import { aiKnowledgeDocuments } from "@/db/schema";
import {
  getCurrentAccount,
  requireRole,
  toErrorResponse,
} from "@/lib/auth/account";
import {
  checkRateLimit,
  rateLimitResponse,
  RATE_LIMITS,
} from "@/lib/rate-limit";
import { loadEmbeddingsKey } from "@/lib/ai/config";
import { ingestDocument, type IngestResult } from "@/lib/ai/knowledge";
import { AiError } from "@/lib/ai/types";
import { getT } from "@/lib/i18n/translate";
import { isUuid } from "@/lib/api/v1/pagination";

const t = getT("Api");

export const Route = createFileRoute("/api/ai/knowledge/$id")({
  server: {
    handlers: {
      GET: async ({ request, params }) => {
        try {
          const { db, accountId } = await getCurrentAccount(request);
          const { id } = params;
          if (!isUuid(id)) {
            return Response.json(
              { error: t("common.notFound") },
              { status: 404 },
            );
          }

          const [data] = await db
            .select({
              id: aiKnowledgeDocuments.id,
              title: aiKnowledgeDocuments.title,
              content: aiKnowledgeDocuments.content,
              updatedAt: aiKnowledgeDocuments.updatedAt,
            })
            .from(aiKnowledgeDocuments)
            .where(
              and(
                eq(aiKnowledgeDocuments.accountId, accountId),
                eq(aiKnowledgeDocuments.id, id),
              ),
            )
            .limit(1);

          if (!data) {
            return Response.json(
              { error: t("common.notFound") },
              { status: 404 },
            );
          }

          return Response.json({
            id: data.id,
            title: data.title,
            content: data.content,
            updated_at: data.updatedAt.toISOString(),
          });
        } catch (err) {
          return toErrorResponse(err);
        }
      },

      PATCH: async ({ request, params }) => {
        try {
          const { db, accountId, userId } = await requireRole(request, "admin");
          const limit = checkRateLimit(
            `ai-kb:${userId}`,
            RATE_LIMITS.adminAction,
          );
          if (!limit.success) return rateLimitResponse(limit);

          const { id } = params;
          if (!isUuid(id)) {
            return Response.json(
              { error: t("common.notFound") },
              { status: 404 },
            );
          }

          const body = (await request.json().catch(() => null)) as Record<
            string,
            unknown
          > | null;
          const title =
            typeof body?.title === "string" ? body.title.trim() : undefined;
          const content =
            typeof body?.content === "string" ? body.content.trim() : undefined;
          if (title === undefined && content === undefined) {
            return Response.json(
              { error: t("ai.knowledge.nothingToUpdate") },
              { status: 400 },
            );
          }
          if (title !== undefined && !title) {
            return Response.json(
              { error: t("common.titleEmpty") },
              { status: 400 },
            );
          }
          if (content !== undefined && !content) {
            return Response.json(
              { error: t("ai.knowledge.contentEmpty") },
              { status: 400 },
            );
          }

          const update: Partial<typeof aiKnowledgeDocuments.$inferInsert> = {
            updatedAt: new Date(),
          };
          if (title !== undefined) update.title = title;
          if (content !== undefined) update.content = content;

          const [updated] = await db
            .update(aiKnowledgeDocuments)
            .set(update)
            .where(
              and(
                eq(aiKnowledgeDocuments.accountId, accountId),
                eq(aiKnowledgeDocuments.id, id),
              ),
            )
            .returning({ id: aiKnowledgeDocuments.id });

          if (!updated) {
            return Response.json(
              { error: t("common.notFound") },
              { status: 404 },
            );
          }

          if (content !== undefined) {
            const { key: embeddingsApiKey, corrupt } = await loadEmbeddingsKey(
              db,
              accountId,
            );
            let ingest: IngestResult;
            try {
              ingest = await ingestDocument(
                db,
                accountId,
                { embeddingsApiKey },
                id,
                content,
              );
            } catch (err) {
              const message =
                err instanceof AiError
                  ? err.message
                  : t("ai.knowledge.indexingFailed");
              console.error("[ai/knowledge/[id] PATCH] ingest error:", err);
              return Response.json(
                {
                  success: true,
                  warning: t("ai.knowledge.updatedNotIndexed", { message }),
                },
                { status: 200 },
              );
            }
            if (ingest.keywordOnly) {
              const message =
                ingest.embedError instanceof AiError
                  ? ingest.embedError.message
                  : t("ai.knowledge.indexingFailed");
              console.error(
                "[ai/knowledge/[id] PATCH] embedding error:",
                ingest.embedError,
              );
              return Response.json({
                success: true,
                keyword_only: true,
                warning: t("ai.knowledge.updatedIndexFailed", { message }),
              });
            }
            if (corrupt) {
              return Response.json({
                success: true,
                warning: t("ai.knowledge.updatedKeywordOnly"),
              });
            }
          }

          return Response.json({ success: true });
        } catch (err) {
          return toErrorResponse(err);
        }
      },

      DELETE: async ({ request, params }) => {
        try {
          const { db, accountId } = await requireRole(request, "admin");
          const { id } = params;
          if (!isUuid(id)) {
            return Response.json(
              { error: t("common.notFound") },
              { status: 404 },
            );
          }

          await db
            .delete(aiKnowledgeDocuments)
            .where(
              and(
                eq(aiKnowledgeDocuments.accountId, accountId),
                eq(aiKnowledgeDocuments.id, id),
              ),
            );
          return Response.json({ success: true });
        } catch (err) {
          return toErrorResponse(err);
        }
      },
    },
  },
});
