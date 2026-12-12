import { and, desc, eq, inArray, isNull, or } from "drizzle-orm";
import { createFileRoute } from "@tanstack/react-router";
import { aiKnowledgeDocuments } from "@/db/schema";
import {
  ForbiddenError,
  getCurrentAccount,
  toErrorResponse,
} from "@/lib/auth/account";
import {
  allowedConfigIds,
  loadNumberAccess,
  readRequestedScope,
  requireNumberRole,
  resolveScope,
} from "@/lib/auth/number-access";
import { hasMinRole } from "@/lib/auth/roles";
import { isUuid } from "@/lib/api/v1/pagination";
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
          const ctx = await getCurrentAccount(request);
          const { db, accountId } = ctx;
          const access = await loadNumberAccess(ctx);
          const managedIds = allowedConfigIds(access, "manager");
          const requested = readRequestedScope(request);

          let scopeCond;
          if (requested) {
            resolveScope(access, requested);
            scopeCond =
              access.isAdmin || managedIds.includes(requested)
                ? or(
                    isNull(aiKnowledgeDocuments.whatsappConfigId),
                    eq(aiKnowledgeDocuments.whatsappConfigId, requested),
                  )
                : isNull(aiKnowledgeDocuments.whatsappConfigId);
          } else if (!access.isAdmin) {
            scopeCond =
              managedIds.length > 0
                ? or(
                    isNull(aiKnowledgeDocuments.whatsappConfigId),
                    inArray(aiKnowledgeDocuments.whatsappConfigId, managedIds),
                  )
                : isNull(aiKnowledgeDocuments.whatsappConfigId);
          }

          const whereCond = scopeCond
            ? and(eq(aiKnowledgeDocuments.accountId, accountId), scopeCond)
            : eq(aiKnowledgeDocuments.accountId, accountId);

          const rows = await db
            .select({
              id: aiKnowledgeDocuments.id,
              title: aiKnowledgeDocuments.title,
              whatsappConfigId: aiKnowledgeDocuments.whatsappConfigId,
              updatedAt: aiKnowledgeDocuments.updatedAt,
            })
            .from(aiKnowledgeDocuments)
            .where(whereCond)
            .orderBy(desc(aiKnowledgeDocuments.updatedAt));

          return Response.json({
            documents: rows.map((r) => ({
              id: r.id,
              title: r.title,
              whatsapp_config_id: r.whatsappConfigId ?? null,
              can_edit:
                access.isAdmin ||
                (r.whatsappConfigId !== null &&
                  managedIds.includes(r.whatsappConfigId)),
              updated_at: r.updatedAt.toISOString(),
            })),
          });
        } catch (err) {
          return toErrorResponse(err);
        }
      },

      POST: async ({ request }) => {
        try {
          const ctx = await getCurrentAccount(request);
          const { db, accountId, userId } = ctx;

          const body = (await request.json().catch(() => null)) as Record<
            string,
            unknown
          > | null;

          const rawConfigId = body?.whatsapp_config_id;
          let targetConfigId: string | null = null;
          if (
            rawConfigId === undefined ||
            rawConfigId === null ||
            rawConfigId === ""
          ) {
            if (!hasMinRole(ctx.role, "admin")) {
              throw new ForbiddenError();
            }
          } else if (typeof rawConfigId === "string" && isUuid(rawConfigId)) {
            await requireNumberRole(ctx, rawConfigId, "manager");
            targetConfigId = rawConfigId;
          } else {
            return Response.json(
              { error: t("common.invalidId") },
              { status: 400 },
            );
          }

          const limit = checkRateLimit(
            `ai-kb:${userId}`,
            RATE_LIMITS.adminAction,
          );
          if (!limit.success) return rateLimitResponse(limit);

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
              whatsappConfigId: targetConfigId,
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
              targetConfigId,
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
