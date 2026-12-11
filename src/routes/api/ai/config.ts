import { and, eq } from "drizzle-orm";
import { createFileRoute } from "@tanstack/react-router";
import { aiConfigs, profiles } from "@/db/schema";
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
import { encrypt, decrypt } from "@/lib/whatsapp/encryption";
import { validateAiCredentials } from "@/lib/ai/validate";
import { embedTexts } from "@/lib/ai/embeddings";
import { AiError, type AiProvider } from "@/lib/ai/types";
import { normalizeOpenAiCompatibleBaseUrl } from "@/lib/ai/providers/openai-compatible";
import { canReuseStoredAiKey } from "@/lib/ai/stored-key";
import { getT } from "@/lib/i18n/translate";
import { isUuid } from "@/lib/api/v1/pagination";

const t = getT("Api");

function bad(message: string) {
  return Response.json({ error: message }, { status: 400 });
}

export const Route = createFileRoute("/api/ai/config")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        try {
          const { db, accountId } = await getCurrentAccount(request);

          const [data] = await db
            .select({
              provider: aiConfigs.provider,
              model: aiConfigs.model,
              base_url: aiConfigs.baseUrl,
              system_prompt: aiConfigs.systemPrompt,
              is_active: aiConfigs.isActive,
              auto_reply_enabled: aiConfigs.autoReplyEnabled,
              auto_reply_max_per_conversation:
                aiConfigs.autoReplyMaxPerConversation,
              handoff_agent_id: aiConfigs.handoffAgentId,
              api_key: aiConfigs.apiKey,
              embeddings_api_key: aiConfigs.embeddingsApiKey,
            })
            .from(aiConfigs)
            .where(eq(aiConfigs.accountId, accountId))
            .limit(1);

          if (!data) return Response.json({ configured: false });
          const { api_key, embeddings_api_key, ...safe } = data;
          return Response.json({
            configured: true,
            has_key: !!api_key,
            has_embeddings_key: !!embeddings_api_key,
            ...safe,
          });
        } catch (err) {
          return toErrorResponse(err);
        }
      },

      POST: async ({ request }) => {
        try {
          const { db, accountId, userId } = await requireRole(request, "admin");

          const limit = checkRateLimit(
            `ai-config:${userId}`,
            RATE_LIMITS.adminAction,
          );
          if (!limit.success) return rateLimitResponse(limit);

          const body = (await request.json().catch(() => null)) as Record<
            string,
            unknown
          > | null;
          if (!body || typeof body !== "object") {
            return bad(t("common.invalidRequestBody"));
          }

          const provider = body.provider as AiProvider;
          if (
            provider !== "openai" &&
            provider !== "anthropic" &&
            provider !== "openai_compatible"
          ) {
            return bad(t("ai.providerInvalid"));
          }
          const model = typeof body.model === "string" ? body.model.trim() : "";
          if (!model) return bad(t("ai.modelRequired"));

          const baseUrlProvided = "base_url" in body;
          const requestedBaseUrl =
            typeof body.base_url === "string" ? body.base_url.trim() : "";

          const systemPrompt =
            typeof body.system_prompt === "string" && body.system_prompt.trim()
              ? body.system_prompt.trim()
              : null;
          const isActive = body.is_active === true;
          const autoReplyEnabled = body.auto_reply_enabled === true;

          let maxPer = Number(body.auto_reply_max_per_conversation);
          if (!Number.isFinite(maxPer)) maxPer = 3;
          maxPer = Math.min(20, Math.max(1, Math.floor(maxPer)));

          const rawHandoff =
            typeof body.handoff_agent_id === "string"
              ? body.handoff_agent_id.trim()
              : "";
          const handoffProvided = "handoff_agent_id" in body;
          let handoffAgentId: string | null = null;
          if (rawHandoff) {
            if (!isUuid(rawHandoff)) return bad(t("ai.handoffNotMember"));
            const [member] = await db
              .select({ userId: profiles.userId })
              .from(profiles)
              .where(
                and(
                  eq(profiles.accountId, accountId),
                  eq(profiles.userId, rawHandoff),
                ),
              )
              .limit(1);
            if (!member) return bad(t("ai.handoffNotMember"));
            handoffAgentId = rawHandoff;
          }

          const rawKey =
            typeof body.api_key === "string" ? body.api_key.trim() : "";

          const rawEmbeddingsKey =
            typeof body.embeddings_api_key === "string"
              ? body.embeddings_api_key.trim()
              : "";
          const clearEmbeddingsKey = body.embeddings_api_key === null;

          const [existing] = await db
            .select({
              id: aiConfigs.id,
              provider: aiConfigs.provider,
              model: aiConfigs.model,
              baseUrl: aiConfigs.baseUrl,
              apiKey: aiConfigs.apiKey,
            })
            .from(aiConfigs)
            .where(eq(aiConfigs.accountId, accountId))
            .limit(1);

          let apiKeyPlain: string;
          let baseUrl: string | null = null;
          if (provider === "openai_compatible") {
            const candidate = baseUrlProvided
              ? requestedBaseUrl
              : existing?.provider === "openai_compatible"
                ? (existing.baseUrl ?? "").trim()
                : "";
            if (!candidate) return bad(t("ai.baseUrlRequired"));
            try {
              normalizeOpenAiCompatibleBaseUrl(candidate);
            } catch (err) {
              return bad(
                err instanceof AiError ? err.message : t("ai.baseUrlInvalid"),
              );
            }
            baseUrl = candidate;
          }

          if (rawKey) {
            apiKeyPlain = rawKey;
          } else if (
            existing?.apiKey &&
            canReuseStoredAiKey(
              {
                provider: existing.provider as AiProvider,
                base_url: existing.baseUrl,
              },
              provider,
              baseUrl,
            )
          ) {
            try {
              apiKeyPlain = decrypt(existing.apiKey);
            } catch {
              return bad(t("ai.storedKeyReenter"));
            }
          } else {
            return bad(t("ai.apiKeyRequired"));
          }

          const credentialsChanged =
            !existing ||
            rawKey !== "" ||
            provider !== existing.provider ||
            model !== existing.model ||
            baseUrl !== (existing.baseUrl ?? null);

          if (credentialsChanged) {
            try {
              await validateAiCredentials({
                provider,
                model,
                apiKey: apiKeyPlain,
                baseUrl,
                systemPrompt,
                isActive,
                autoReplyEnabled,
                autoReplyMaxPerConversation: maxPer,
                handoffAgentId: null,
                embeddingsApiKey: null,
              });
            } catch (err) {
              if (err instanceof AiError) {
                return Response.json(
                  { error: err.message, code: err.code },
                  { status: 400 },
                );
              }
              console.error("[ai/config POST] validation error:", err);
              return bad(t("ai.validateWithProviderFailed"));
            }
          }

          if (rawEmbeddingsKey) {
            try {
              await embedTexts(rawEmbeddingsKey, ["ping"]);
            } catch (err) {
              if (err instanceof AiError) {
                return Response.json(
                  {
                    error: t("ai.embeddingsKeyError", { message: err.message }),
                    code: err.code,
                  },
                  { status: 400 },
                );
              }
              console.error(
                "[ai/config POST] embeddings validation error:",
                err,
              );
              return bad(t("ai.validateEmbeddingsFailed"));
            }
          }

          const encryptedKey = rawKey ? encrypt(rawKey) : null;
          const shared: Partial<typeof aiConfigs.$inferInsert> = {
            provider,
            model,
            baseUrl,
            systemPrompt,
            isActive,
            autoReplyEnabled,
            autoReplyMaxPerConversation: maxPer,
            updatedAt: new Date(),
          };
          if (handoffProvided) shared.handoffAgentId = handoffAgentId;
          if (rawEmbeddingsKey) {
            shared.embeddingsApiKey = encrypt(rawEmbeddingsKey);
          } else if (clearEmbeddingsKey) {
            shared.embeddingsApiKey = null;
          }

          if (existing) {
            await db
              .update(aiConfigs)
              .set(encryptedKey ? { ...shared, apiKey: encryptedKey } : shared)
              .where(eq(aiConfigs.accountId, accountId));
          } else {
            await db.insert(aiConfigs).values({
              accountId,
              createdBy: userId,
              apiKey: encryptedKey!,
              provider,
              model,
              baseUrl,
              systemPrompt,
              isActive,
              autoReplyEnabled,
              autoReplyMaxPerConversation: maxPer,
              handoffAgentId: handoffProvided ? handoffAgentId : null,
              embeddingsApiKey: shared.embeddingsApiKey ?? null,
            });
          }

          return Response.json({ success: true });
        } catch (err) {
          return toErrorResponse(err);
        }
      },

      DELETE: async ({ request }) => {
        try {
          const { db, accountId } = await requireRole(request, "admin");
          await db
            .delete(aiConfigs)
            .where(eq(aiConfigs.accountId, accountId));
          return Response.json({ success: true });
        } catch (err) {
          return toErrorResponse(err);
        }
      },
    },
  },
});
