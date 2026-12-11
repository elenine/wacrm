import { createFileRoute } from "@tanstack/react-router";
import { requireRole, toErrorResponse } from "@/lib/auth/account";
import {
  checkRateLimit,
  rateLimitResponse,
  RATE_LIMITS,
} from "@/lib/rate-limit";
import { loadAiConfig } from "@/lib/ai/config";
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
          const { db, accountId, userId } = await requireRole(request, "agent");

          const limit = checkRateLimit(
            `ai-playground:${userId}`,
            RATE_LIMITS.aiDraft,
          );
          if (!limit.success) return rateLimitResponse(limit);

          const body = (await request.json().catch(() => null)) as Record<
            string,
            unknown
          > | null;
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

          const config = await loadAiConfig(db, accountId, {
            requireActive: false,
          }).catch((err) => {
            console.error("[ai/playground] loadAiConfig error:", err);
            throw new AiError(t("ai.storedKeyUndecryptable"), {
              code: "key_decrypt_failed",
              status: 400,
            });
          });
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
