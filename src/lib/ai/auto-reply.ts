import { and, desc, eq, inArray } from "drizzle-orm";
import { getDb, type Db } from "@/db";
import { automations, contacts, conversations, messages } from "@/db/schema";
import { claimAiReplySlot } from "@/db/services/ai";
import {
  assignConversation,
  serializeConversationRealtime,
} from "@/db/services/conversations";
import { toPreferredLanguage } from "@/lib/language/preferred-language";
import {
  engineSendText,
  loadAccountMetaCredentials,
} from "@/lib/flows/meta-send";
import { sendTypingIndicator } from "@/lib/whatsapp/meta-api";
import { checkRateLimit, RATE_LIMITS } from "@/lib/rate-limit";
import { runsOnNumber } from "@/lib/numbers/runs-on";
import { publishRealtimeEvent } from "@/lib/realtime/publish";
import { runInBackground } from "@/lib/runtime-context";
import { loadAiConfig } from "./config";
import { loadNumberAgent, mergeNumberAgent } from "./number-agent";
import { buildConversationContext } from "./context";
import { retrieveKnowledge } from "./knowledge";
import { generateReply } from "./generate";
import { buildSystemPrompt } from "./defaults";
import { buildHandoffSummary } from "./handoff";
import { logAiUsage } from "./usage";
import { latestUserMessage } from "./query";

interface DispatchArgs {
  /** Tenancy key — drives config, contact, and whatsapp_config lookups. */
  accountId: string;
  conversationId: string;
  contactId: string;
  /** The account's WhatsApp config owner, used for the outbound send's
   *  audit columns (mirrors how the flow runner passes it through). */
  configOwnerUserId: string;
  /** Meta's wamid of the customer message we're replying to. When set,
   *  a typing indicator (which also marks it read) is shown while the
   *  reply is generated. Optional so older callers keep working. */
  inboundMessageId?: string;
}

/**
 * AI auto-reply for a freshly-arrived inbound message.
 *
 * Invoked from the WhatsApp webhook's background block, only when no
 * deterministic flow consumed the message (flows win). Mirrors the flow
 * runner's contract: it owns its try/catch and NEVER throws — a failing
 * or slow LLM call must not affect the webhook's 200 to Meta.
 */
export async function dispatchInboundToAiReply(
  args: DispatchArgs,
): Promise<boolean> {
  const {
    accountId,
    conversationId,
    contactId,
    configOwnerUserId,
    inboundMessageId,
  } = args;

  try {
    const db = getDb();

    const baseConfig = await loadAiConfig(db, accountId);
    if (!baseConfig) return false;

    const [conv] = await db
      .select({
        assignedAgentId: conversations.assignedAgentId,
        aiAutoreplyDisabled: conversations.aiAutoreplyDisabled,
        aiReplyCount: conversations.aiReplyCount,
        whatsappConfigId: conversations.whatsappConfigId,
      })
      .from(conversations)
      .where(
        and(
          eq(conversations.id, conversationId),
          eq(conversations.accountId, accountId),
        ),
      )
      .limit(1);

    if (!conv) return false;
    if (conv.assignedAgentId) return false; // a human owns this thread
    if (conv.aiAutoreplyDisabled) return false; // handed off / turned off here

    const numberAgent = await loadNumberAgent(db, conv.whatsappConfigId);
    const config = mergeNumberAgent(baseConfig, numberAgent);
    if (!config || !config.autoReplyEnabled) return false;

    if (conv.aiReplyCount >= config.autoReplyMaxPerConversation) return false;

    // Deterministic, user-configured responders win over the LLM — the
    // caller already excludes messages a Flow consumed.
    const autoResponders = await db
      .select({
        id: automations.id,
        appliesToAllNumbers: automations.appliesToAllNumbers,
        whatsappConfigIds: automations.whatsappConfigIds,
      })
      .from(automations)
      .where(
        and(
          eq(automations.accountId, accountId),
          eq(automations.isActive, true),
          inArray(automations.triggerType, [
            "new_message_received",
            "keyword_match",
          ]),
        ),
      )
      .limit(100);
    if (
      autoResponders.some((a) =>
        runsOnNumber(
          {
            applies_to_all_numbers: a.appliesToAllNumbers,
            whatsapp_config_ids: a.whatsappConfigIds,
          },
          conv.whatsappConfigId,
        ),
      )
    ) {
      return false;
    }

    const chatMessages = await buildConversationContext(db, conversationId);
    if (chatMessages.length === 0) return false;

    // Account-wide throttle on the shared BYO key.
    const acctLimit = checkRateLimit(
      `ai-autoreply:${accountId}`,
      RATE_LIMITS.aiAutoReplyAccount,
    );
    if (!acctLimit.success) {
      console.warn(
        `[ai auto-reply] account ${accountId} hit the per-account rate limit — skipping this inbound.`,
      );
      return false;
    }

    if (inboundMessageId) {
      await showTypingIndicator(
        db,
        accountId,
        inboundMessageId,
        conv.whatsappConfigId,
      );
    }

    const knowledge = await retrieveKnowledge(
      db,
      accountId,
      config,
      latestUserMessage(chatMessages),
      5,
      conv.whatsappConfigId,
    );

    const preferredLanguage = await readPreferredLanguage(
      db,
      accountId,
      contactId,
    );

    const systemPrompt = buildSystemPrompt({
      userPrompt: config.systemPrompt,
      mode: "auto_reply",
      knowledge,
      preferredLanguage,
    });

    const { text, handoff, usage } = await generateReply({
      config,
      systemPrompt,
      messages: chatMessages,
    });

    runInBackground(() =>
      logAiUsage(db, {
        accountId,
        conversationId,
        mode: "auto_reply",
        provider: config.provider,
        model: config.model,
        usage,
      }),
    );

    if (handoff || !text) {
      const summary = buildHandoffSummary({
        messages: chatMessages,
        replyCount: conv.aiReplyCount ?? 0,
      });

      const [pausedConv] = await db
        .update(conversations)
        .set({
          aiAutoreplyDisabled: true,
          aiHandoffSummary: summary,
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(conversations.id, conversationId),
            eq(conversations.accountId, accountId),
          ),
        )
        .returning();

      if (pausedConv) {
        publishRealtimeEvent(accountId, {
          table: "conversations",
          eventType: "UPDATE",
          new: serializeConversationRealtime(pausedConv),
          old: { id: pausedConv.id },
        });
      }

      // Only assign when a handoff agent is configured AND the thread
      // isn't already owned by a human.
      if (config.handoffAgentId && !pausedConv?.assignedAgentId) {
        await assignConversation(db, {
          accountId,
          conversationId,
          assigneeUserId: config.handoffAgentId,
        });
      }
      return false;
    }

    if (
      inboundMessageId &&
      (await hasNewerInbound(db, conversationId, inboundMessageId))
    ) {
      return false;
    }

    const claimed = await claimAiReplySlot(
      db,
      conversationId,
      config.autoReplyMaxPerConversation,
    );
    if (!claimed) return false;

    await engineSendText({
      accountId,
      userId: configOwnerUserId,
      conversationId,
      contactId,
      text,
      aiGenerated: true,
    });
    return true;
  } catch (err) {
    console.error("[ai auto-reply] dispatch failed:", err);
    return false;
  }
}

async function readPreferredLanguage(
  db: Db,
  accountId: string,
  contactId: string,
) {
  try {
    const [row] = await db
      .select({ preferredLanguage: contacts.preferredLanguage })
      .from(contacts)
      .where(
        and(eq(contacts.id, contactId), eq(contacts.accountId, accountId)),
      )
      .limit(1);
    return row ? toPreferredLanguage(row.preferredLanguage) : null;
  } catch {
    return null;
  }
}

async function hasNewerInbound(
  db: Db,
  conversationId: string,
  inboundMessageId: string,
): Promise<boolean> {
  const rows = await db
    .select({ messageId: messages.messageId })
    .from(messages)
    .where(
      and(
        eq(messages.conversationId, conversationId),
        eq(messages.senderType, "customer"),
      ),
    )
    .orderBy(desc(messages.createdAt))
    .limit(1);

  if (rows.length === 0) return false;
  return rows[0].messageId !== inboundMessageId;
}

/**
 * Best-effort "typing…" for the inbound we're about to answer. Swallows
 * every failure (no WhatsApp config, bad token, Meta 4xx) with a warning
 * — the indicator is cosmetic, the reply is not.
 */
async function showTypingIndicator(
  db: Db,
  accountId: string,
  inboundMessageId: string,
  whatsappConfigId?: string | null,
): Promise<void> {
  try {
    const { phoneNumberId, accessToken } = whatsappConfigId
      ? await loadAccountMetaCredentials(db, accountId, whatsappConfigId)
      : await loadAccountMetaCredentials(db, accountId);
    await sendTypingIndicator({
      phoneNumberId,
      accessToken,
      messageId: inboundMessageId,
    });
  } catch (err) {
    console.warn("[ai auto-reply] typing indicator failed (continuing):", err);
  }
}
