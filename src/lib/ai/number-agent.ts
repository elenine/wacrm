import { eq } from "drizzle-orm";
import type { Db } from "@/db";
import { aiNumberAgents } from "@/db/schema";
import type { AiConfig } from "./types";

/** Per-number AI agent override (provider + key stay workspace-wide). */
export interface NumberAgent {
  enabled: boolean;
  inheritPrompt: boolean;
  systemPrompt: string | null;
  autoReplyEnabled: boolean;
  autoReplyMaxPerConversation: number;
  handoffAgentId: string | null;
}

export const DEFAULT_NUMBER_AGENT: NumberAgent = {
  enabled: true,
  inheritPrompt: true,
  systemPrompt: null,
  autoReplyEnabled: false,
  autoReplyMaxPerConversation: 3,
  handoffAgentId: null,
};

type AgentRow = typeof aiNumberAgents.$inferSelect;

export function rowToNumberAgent(row: AgentRow): NumberAgent {
  return {
    enabled: row.enabled,
    inheritPrompt: row.inheritPrompt,
    systemPrompt: row.systemPrompt ?? null,
    autoReplyEnabled: row.autoReplyEnabled,
    autoReplyMaxPerConversation: row.autoReplyMaxPerConversation,
    handoffAgentId: row.handoffAgentId ?? null,
  };
}

/** The number's override, or `null` when the number never configured one. */
export async function loadNumberAgent(
  db: Db,
  configId: string | null | undefined,
): Promise<NumberAgent | null> {
  if (!configId) return null;
  const [row] = await db
    .select()
    .from(aiNumberAgents)
    .where(eq(aiNumberAgents.whatsappConfigId, configId))
    .limit(1);
  return row ? rowToNumberAgent(row) : null;
}

/**
 * Overlay a number's agent on the workspace config.
 *  - no override  → workspace behaviour, unchanged
 *  - disabled     → `null` (AI is off for this number)
 *  - otherwise    → auto-reply switch/cap/handoff/prompt come from the number
 */
export function mergeNumberAgent(
  config: AiConfig,
  agent: NumberAgent | null,
): AiConfig | null {
  if (!agent) return config;
  if (!agent.enabled) return null;
  return {
    ...config,
    autoReplyEnabled: agent.autoReplyEnabled,
    autoReplyMaxPerConversation: agent.autoReplyMaxPerConversation,
    handoffAgentId: agent.handoffAgentId ?? config.handoffAgentId,
    systemPrompt: agent.inheritPrompt
      ? config.systemPrompt
      : (agent.systemPrompt?.trim() || config.systemPrompt),
  };
}
