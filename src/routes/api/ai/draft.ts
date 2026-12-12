import { and, eq } from "drizzle-orm";
import { createFileRoute } from "@tanstack/react-router";
import { contacts } from "@/db/schema";
import { getCurrentAccount, toErrorResponse } from "@/lib/auth/account";
import { requireConversationAccess } from "@/lib/auth/number-access";
import {
  checkRateLimit,
  rateLimitResponse,
  RATE_LIMITS,
} from "@/lib/rate-limit";
import { loadAiConfig } from "@/lib/ai/config";
import { loadNumberAgent, mergeNumberAgent } from "@/lib/ai/number-agent";
import { buildConversationContext } from "@/lib/ai/context";
import { retrieveKnowledge } from "@/lib/ai/knowledge";
import { generateReply } from "@/lib/ai/generate";
import { buildSystemPrompt } from "@/lib/ai/defaults";
import { latestUserMessage } from "@/lib/ai/query";
import { logAiUsage } from "@/lib/ai/usage";
import { AiError } from "@/lib/ai/types";
import { getT } from "@/lib/i18n/translate";
import { toPreferredLanguage } from "@/lib/language/preferred-language";
import { runInBackground } from "@/lib/runtime-context";
import { isUuid } from "@/lib/api/v1/pagination";

const t = getT("Api");

export const Route = createFileRoute("/api/ai/draft")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        try {
          const ctx = await getCurrentAccount(request);
          const { db, accountId, userId } = ctx;

          const userLimit = checkRateLimit(
            `ai-draft:${userId}`,
            RATE_LIMITS.aiDraft,
          );
          if (!userLimit.success) return rateLimitResponse(userLimit);

          const accountLimit = checkRateLimit(
            `ai-draft-acct:${accountId}`,
            RATE_LIMITS.aiDraftAccount,
          );
          if (!accountLimit.success) return rateLimitResponse(accountLimit);

          const body = (await request.json().catch(() => null)) as Record<
            string,
            unknown
          > | null;
          const conversationId =
            body && typeof body.conversation_id === "string"
              ? body.conversation_id
              : "";
          if (!conversationId) {
            return Response.json(
              { error: t("ai.conversationIdRequired") },
              { status: 400 },
            );
          }
          if (!isUuid(conversationId)) {
            return Response.json(
              { error: t("common.conversationNotFound") },
              { status: 404 },
            );
          }

          const convAccess = await requireConversationAccess(
            ctx,
            conversationId,
            "agent",
          );
          const targetConfigId =
            convAccess.whatsappConfigId ?? convAccess.access.defaultConfigId;

          const baseConfig = await loadAiConfig(db, accountId).catch((err) => {
            console.error("[ai/draft] loadAiConfig error:", err);
            throw new AiError(t("ai.storedKeyUndecryptable"), {
              code: "key_decrypt_failed",
              status: 400,
            });
          });
          if (!baseConfig) {
            return Response.json(
              {
                error: t("ai.notConfigured"),
                code: "ai_not_configured",
              },
              { status: 400 },
            );
          }

          const numberAgent = await loadNumberAgent(db, targetConfigId);
          const config = mergeNumberAgent(baseConfig, numberAgent);
          if (!config) {
            return Response.json(
              {
                error: t("ai.notConfigured"),
                code: "ai_not_configured",
              },
              { status: 400 },
            );
          }

          const messages = await buildConversationContext(db, conversationId);
          if (messages.length === 0) {
            return Response.json(
              {
                error: t("ai.noMessages"),
                code: "no_messages",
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
            targetConfigId,
          );

          let preferredLanguage = null;
          if (convAccess.contactId) {
            const [contact] = await db
              .select({ preferredLanguage: contacts.preferredLanguage })
              .from(contacts)
              .where(
                and(
                  eq(contacts.id, convAccess.contactId),
                  eq(contacts.accountId, accountId),
                ),
              )
              .limit(1);
            preferredLanguage = contact
              ? toPreferredLanguage(contact.preferredLanguage)
              : null;
          }

          const systemPrompt = buildSystemPrompt({
            userPrompt: config.systemPrompt,
            mode: "draft",
            knowledge,
            preferredLanguage,
          });

          const { text, usage } = await generateReply({
            config,
            systemPrompt,
            messages,
          });

          runInBackground(() =>
            logAiUsage(db, {
              accountId,
              conversationId,
              mode: "draft",
              provider: config.provider,
              model: config.model,
              usage,
            }),
          );

          return Response.json({ draft: text });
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
