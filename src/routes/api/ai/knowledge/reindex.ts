import { and, eq } from "drizzle-orm";
import { createFileRoute } from "@tanstack/react-router";
import { aiKnowledgeDocuments } from "@/db/schema";
import {
  ForbiddenError,
  getCurrentAccount,
  toErrorResponse,
} from "@/lib/auth/account";
import { requireNumberRole } from "@/lib/auth/number-access";
import { hasMinRole } from "@/lib/auth/roles";
import { isUuid } from "@/lib/api/v1/pagination";
import {
  checkRateLimit,
  rateLimitResponse,
  RATE_LIMITS,
} from "@/lib/rate-limit";
import { loadEmbeddingsKey } from "@/lib/ai/config";
import { ingestDocument } from "@/lib/ai/knowledge";
import { AiError } from "@/lib/ai/types";
import { getT } from "@/lib/i18n/translate";

const t = getT("Api");

function describeError(err: unknown): string {
  return err instanceof AiError ? err.message : String(err);
}

export const Route = createFileRoute("/api/ai/knowledge/reindex")({
  server: {
    handlers: {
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
            `ai-kb-reindex:${userId}`,
            RATE_LIMITS.adminAction,
          );
          if (!limit.success) return rateLimitResponse(limit);

          const docs = await db
            .select({
              id: aiKnowledgeDocuments.id,
              content: aiKnowledgeDocuments.content,
              whatsappConfigId: aiKnowledgeDocuments.whatsappConfigId,
            })
            .from(aiKnowledgeDocuments)
            .where(
              targetConfigId
                ? and(
                    eq(aiKnowledgeDocuments.accountId, accountId),
                    eq(aiKnowledgeDocuments.whatsappConfigId, targetConfigId),
                  )
                : eq(aiKnowledgeDocuments.accountId, accountId),
            );

          const { key: embeddingsApiKey, corrupt } = await loadEmbeddingsKey(
            db,
            accountId,
          );
          if (corrupt) {
            return Response.json(
              {
                success: false,
                reindexed: 0,
                error: t("ai.knowledge.reindexKeyCorrupt"),
              },
              { status: 200 },
            );
          }

          const total = docs.length;
          let reindexed = 0;
          const failed: string[] = [];
          const keywordOnly: string[] = [];

          for (const doc of docs) {
            try {
              const result = await ingestDocument(
                db,
                accountId,
                { embeddingsApiKey },
                doc.id,
                doc.content,
                doc.whatsappConfigId,
              );
              reindexed += 1;
              if (result.keywordOnly) {
                keywordOnly.push(doc.id);
                console.error(
                  `[ai/knowledge/reindex] doc ${doc.id} keyword-only:`,
                  describeError(result.embedError),
                );
              }
            } catch (err) {
              failed.push(doc.id);
              console.error(
                `[ai/knowledge/reindex] doc ${doc.id} failed:`,
                describeError(err),
              );
            }
          }

          return Response.json({
            success: failed.length === 0,
            reindexed,
            total,
            failed,
            keyword_only: keywordOnly,
          });
        } catch (err) {
          return toErrorResponse(err);
        }
      },
    },
  },
});
