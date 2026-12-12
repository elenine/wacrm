import { createFileRoute } from "@tanstack/react-router";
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
import { loadAiConfig } from "@/lib/ai/config";
import { loadNumberAgent, mergeNumberAgent } from "@/lib/ai/number-agent";
import { retrieveKnowledge } from "@/lib/ai/knowledge";
import { generateReply } from "@/lib/ai/generate";
import { buildSystemPrompt } from "@/lib/ai/defaults";
import { latestUserMessage } from "@/lib/ai/query";
import { AiError, type ChatMessage } from "@/lib/ai/types";
import { getT } from "@/lib/i18n/translate";

const t = getT("Api");

const MAX_TURNS = 20;

export const Route = createFileRoute("/api/ai/playground")({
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
          let configId: string | null = null;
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
            configId = rawConfigId;
          } else {
            return Response.json(
              { error: t("common.invalidId") },
              { status: 400 },
            );
          }

          const limit = checkRateLimit(
            `ai-playground:${userId}`,
            RATE_LIMITS.aiDraft,
          );
          if (!limit.success) return rateLimitResponse(limit);

          const rawMessages = Array.isArray(body?.messages)
            ? body.messages
            : null;
          if (!rawMessages) {
            return Response.json(
              { error: t("ai.messagesRequired") },
              { status: 400 },
            );
          }

          const messages: ChatMessage[] = rawMessages
            .filter(
              (m: unknown): m is ChatMessage =>
                !!m &&
                typeof m === "object" &&
                ((m as ChatMessage).role === "user" ||
                  (m as ChatMessage).role === "assistant") &&
                typeof (m as ChatMessage).content === "string" &&
                (m as ChatMessage).content.trim().length > 0,
            )
            .slice(-MAX_TURNS);

          if (messages.length === 0) {
            return Response.json(
              { error: t("ai.sendMessageToTest") },
              { status: 400 },
            );
          }

          const baseConfig = await loadAiConfig(db, accountId, {
            requireActive: false,
          }).catch((err) => {
            console.error("[ai/playground] loadAiConfig error:", err);
            throw new AiError(t("ai.storedKeyUndecryptable"), {
              code: "key_decrypt_failed",
              status: 400,
            });
          });
          if (!baseConfig) {
            return Response.json(
              {
                error: t("ai.noAgentConfigured"),
                code: "ai_not_configured",
              },
              { status: 400 },
            );
          }

          const numberAgent = configId
            ? await loadNumberAgent(db, configId)
            : null;
          const config = mergeNumberAgent(baseConfig, numberAgent);
          if (!config) {
            return Response.json(
              {
                error: t("ai.noAgentConfigured"),
                code: "ai_not_configured",
              },
              { status: 400 },
            );
          }

          const knowledge = await retrieveKnowledge(
            db,
            accountId,
            config,
            latestUserMessage(messages),
            5,
            configId,
          );
          const systemPrompt = buildSystemPrompt({
            userPrompt: config.systemPrompt,
            mode: "auto_reply",
            knowledge,
          });

          const { text, handoff } = await generateReply({
            config,
            systemPrompt,
            messages,
          });
          return Response.json({ reply: text, handoff });
        } catch (err) {
          if (err instanceof AiError) {
            return Response.json(
              { error: err.message, code: err.code },
              { status: err.status },
            );
          }
          return toErrorResponse(err);
        }
      },
    },
  },
});
