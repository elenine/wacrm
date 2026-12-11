import { desc, eq } from "drizzle-orm";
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

const t = getT("Api");

export const Route = createFileRoute("/api/ai/knowledge/")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        try {
          const { db, accountId } = await getCurrentAccount(request);
          const rows = await db
            .select({
              id: aiKnowledgeDocuments.id,
              title: aiKnowledgeDocuments.title,
              updatedAt: aiKnowledgeDocuments.updatedAt,
            })
            .from(aiKnowledgeDocuments)
            .where(eq(aiKnowledgeDocuments.accountId, accountId))
            .orderBy(desc(aiKnowledgeDocuments.updatedAt));

          return Response.json({
            documents: rows.map((r) => ({
              id: r.id,
              title: r.title,
              updated_at: r.updatedAt.toISOString(),
            })),
          });
        } catch (err) {
          return toErrorResponse(err);
        }
      },

      POST: async ({ request }) => {
        try {
          const { db, accountId, userId } = await requireRole(request, "admin");
          const limit = checkRateLimit(
            `ai-kb:${userId}`,
            RATE_LIMITS.adminAction,
          );
          if (!limit.success) return rateLimitResponse(limit);

          const body = (await request.json().catch(() => null)) as Record<
            string,
            unknown
          > | null;
          const title =
            typeof body?.title === "string" ? body.title.trim() : "";
          const content =
            typeof body?.content === "string" ? body.content.trim() : "";
          if (!title || !content) {
            return Response.json(
              { error: t("ai.knowledge.titleContentRequired") },
              { status: 400 },
            );
          }

          const [doc] = await db
            .insert(aiKnowledgeDocuments)
            .values({
              accountId,
              createdBy: userId,
              title,
              content,
            })
            .returning({ id: aiKnowledgeDocuments.id });

          if (!doc) {
            return Response.json(
              { error: t("ai.knowledge.saveDocFailed") },
              { status: 500 },
            );
          }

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
              doc.id,
              content,
            );
          } catch (err) {
            const message =
              err instanceof AiError
                ? err.message
                : t("ai.knowledge.indexingFailed");
            console.error("[ai/knowledge POST] ingest error:", err);
            return Response.json(
              {
                success: true,
                id: doc.id,
                warning: t("ai.knowledge.savedNotIndexed", { message }),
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
              "[ai/knowledge POST] embedding error:",
              ingest.embedError,
            );
            return Response.json({
              success: true,
              id: doc.id,
              keyword_only: true,
              warning: t("ai.knowledge.savedIndexFailed", { message }),
            });
          }

          if (corrupt) {
            return Response.json({
              success: true,
              id: doc.id,
              warning: t("ai.knowledge.savedKeywordOnly"),
            });
          }

          return Response.json({ success: true, id: doc.id });
        } catch (err) {
          return toErrorResponse(err);
        }
      },
    },
  },
});
