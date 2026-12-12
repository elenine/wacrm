import { describe, expect, it } from "vitest";
import { mergeNumberAgent, DEFAULT_NUMBER_AGENT } from "./number-agent";
import type { AiConfig } from "./types";

const base: AiConfig = {
  provider: "openai",
  model: "gpt-4.1-mini",
  baseUrl: null,
  apiKey: "k",
  systemPrompt: "workspace prompt",
  isActive: true,
  autoReplyEnabled: true,
  autoReplyMaxPerConversation: 5,
  handoffAgentId: "workspace-agent",
  embeddingsApiKey: null,
};

describe("mergeNumberAgent", () => {
  it("keeps workspace behaviour when the number has no override", () => {
    expect(mergeNumberAgent(base, null)).toBe(base);
  });

  it("returns null when the number's agent is disabled", () => {
    expect(mergeNumberAgent(base, { ...DEFAULT_NUMBER_AGENT, enabled: false })).toBeNull();
  });

  it("takes auto-reply switch, cap and handoff from the number", () => {
    const merged = mergeNumberAgent(base, {
      ...DEFAULT_NUMBER_AGENT,
      autoReplyEnabled: false,
      autoReplyMaxPerConversation: 2,
      handoffAgentId: "number-agent",
    });
    expect(merged).toMatchObject({
      autoReplyEnabled: false,
      autoReplyMaxPerConversation: 2,
      handoffAgentId: "number-agent",
      apiKey: "k",
      provider: "openai",
    });
  });

  it("falls back to the workspace handoff agent when the number has none", () => {
    expect(
      mergeNumberAgent(base, { ...DEFAULT_NUMBER_AGENT, handoffAgentId: null })?.handoffAgentId,
    ).toBe("workspace-agent");
  });

  it("uses the number's own prompt only when not inheriting", () => {
    const own = { ...DEFAULT_NUMBER_AGENT, inheritPrompt: false, systemPrompt: "sales prompt" };
    expect(mergeNumberAgent(base, own)?.systemPrompt).toBe("sales prompt");
    expect(mergeNumberAgent(base, { ...own, inheritPrompt: true })?.systemPrompt).toBe("workspace prompt");
    expect(mergeNumberAgent(base, { ...own, systemPrompt: "  " })?.systemPrompt).toBe("workspace prompt");
  });
});
