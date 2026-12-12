import { describe, it, expect, vi, beforeEach } from "vitest";
import { automations, contacts, conversations, messages } from "@/db/schema";
import type { AiConfig } from "./types";

const h = vi.hoisted(() => ({
  loadAiConfig: vi.fn(),
  loadNumberAgent: vi.fn(),
  buildConversationContext: vi.fn(),
  retrieveKnowledge: vi.fn(),
  generateReply: vi.fn(),
  engineSendText: vi.fn(),
  loadAccountMetaCredentials: vi.fn(),
  sendTypingIndicator: vi.fn(),
  claimAiReplySlot: vi.fn(),
  assignConversation: vi.fn(),
  publishRealtimeEvent: vi.fn(),
  state: {
    conv: null as {
      assignedAgentId: string | null;
      aiAutoreplyDisabled: boolean;
      aiReplyCount: number;
      whatsappConfigId?: string | null;
    } | null,
    autoResponders: [] as {
      id: string;
      appliesToAllNumbers?: boolean;
      whatsappConfigIds?: string[];
    }[],
    claim: true,
    updatePayload: null as Record<string, unknown> | null,
    updates: [] as Record<string, unknown>[],
    latestInbound: [] as { messageId: string }[],
  },
}));

vi.mock("./config", () => ({ loadAiConfig: h.loadAiConfig }));
vi.mock("./number-agent", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./number-agent")>()),
  loadNumberAgent: h.loadNumberAgent,
}));
vi.mock("./context", () => ({
  buildConversationContext: h.buildConversationContext,
}));
vi.mock("./knowledge", () => ({ retrieveKnowledge: h.retrieveKnowledge }));
vi.mock("./generate", () => ({ generateReply: h.generateReply }));
vi.mock("@/lib/flows/meta-send", () => ({
  engineSendText: h.engineSendText,
  loadAccountMetaCredentials: h.loadAccountMetaCredentials,
}));
vi.mock("@/lib/whatsapp/meta-api", () => ({
  sendTypingIndicator: h.sendTypingIndicator,
}));
vi.mock("@/db/services/ai", () => ({
  claimAiReplySlot: h.claimAiReplySlot,
}));
vi.mock("@/db/services/conversations", () => ({
  assignConversation: h.assignConversation,
  serializeConversationRealtime: (row: Record<string, unknown>) => row,
}));
vi.mock("@/lib/realtime/publish", () => ({
  publishRealtimeEvent: h.publishRealtimeEvent,
}));
vi.mock("@/lib/runtime-context", () => ({
  runInBackground: (fn: () => Promise<unknown>) => {
    void fn();
  },
}));
vi.mock("@/db", () => ({
  getDb: () => ({
    select: () => ({
      from: (table: unknown) => {
        if (table === automations) {
          return {
            where: () => ({
              limit: async () => h.state.autoResponders,
            }),
          };
        }
        if (table === messages) {
          return {
            where: () => ({
              orderBy: () => ({
                limit: async () => h.state.latestInbound,
              }),
            }),
          };
        }
        if (table === contacts) {
          return {
            where: () => ({
              limit: async () => [{ preferredLanguage: null }],
            }),
          };
        }
        if (table === conversations) {
          return {
            where: () => ({
              limit: async () => (h.state.conv ? [h.state.conv] : []),
            }),
          };
        }
        return {
          where: () => ({
            limit: async () => [],
          }),
        };
      },
    }),
    update: () => ({
      set: (payload: Record<string, unknown>) => {
        h.state.updatePayload = { ...h.state.updatePayload, ...payload };
        h.state.updates.push(payload);
        return {
          where: () => ({
            returning: async () => [
              {
                id: "conv-1",
                assignedAgentId: h.state.conv?.assignedAgentId ?? null,
                ...payload,
              },
            ],
          }),
        };
      },
    }),
    insert: () => ({
      values: async () => undefined,
    }),
  }),
}));

import { dispatchInboundToAiReply } from "./auto-reply";

const ARGS = {
  accountId: "acct-1",
  conversationId: "conv-1",
  contactId: "contact-1",
  configOwnerUserId: "user-1",
  inboundMessageId: "wamid.inbound-1",
};

function aiConfig(overrides: Partial<AiConfig> = {}): AiConfig {
  return {
    provider: "openai",
    model: "gpt-test",
    baseUrl: null,
    apiKey: "sk-test",
    systemPrompt: null,
    isActive: true,
    autoReplyEnabled: true,
    autoReplyMaxPerConversation: 3,
    handoffAgentId: null,
    embeddingsApiKey: null,
    ...overrides,
  };
}

beforeEach(() => {
  h.state.conv = {
    assignedAgentId: null,
    aiAutoreplyDisabled: false,
    aiReplyCount: 0,
  };
  h.state.autoResponders = [];
  h.state.claim = true;
  h.state.updatePayload = null;
  h.state.updates = [];
  h.state.latestInbound = [{ messageId: "wamid.inbound-1" }];
  h.loadAiConfig.mockResolvedValue(aiConfig());
  h.loadNumberAgent.mockResolvedValue(null);
  h.buildConversationContext.mockResolvedValue([{ role: "user", content: "hi" }]);
  h.retrieveKnowledge.mockResolvedValue([]);
  h.generateReply.mockResolvedValue({ text: "Hello!", handoff: false });
  h.engineSendText.mockResolvedValue({ whatsapp_message_id: "m1" });
  h.loadAccountMetaCredentials.mockResolvedValue({
    phoneNumberId: "pn-1",
    accessToken: "tok",
  });
  h.sendTypingIndicator.mockResolvedValue(undefined);
  h.claimAiReplySlot.mockImplementation(async () => h.state.claim);
  h.assignConversation.mockResolvedValue(null);
  h.publishRealtimeEvent.mockReset();
});

describe("dispatchInboundToAiReply — eligibility gates", () => {
  it("claims a slot and sends on the happy path", async () => {
    await dispatchInboundToAiReply(ARGS);
    expect(h.claimAiReplySlot).toHaveBeenCalledWith(
      expect.anything(),
      "conv-1",
      3,
    );
    expect(h.engineSendText).toHaveBeenCalledWith(
      expect.objectContaining({ conversationId: "conv-1", text: "Hello!" }),
    );
  });

  it("grounds the reply in retrieved knowledge", async () => {
    h.retrieveKnowledge.mockResolvedValue(["Returns accepted within 30 days."]);
    await dispatchInboundToAiReply(ARGS);
    expect(h.retrieveKnowledge).toHaveBeenCalled();
    const systemPrompt = h.generateReply.mock.calls[0][0].systemPrompt as string;
    expect(systemPrompt).toContain("Returns accepted within 30 days.");
  });

  it("stands down when an active message-level automation exists", async () => {
    h.state.autoResponders = [{ id: "auto-1" }];
    await dispatchInboundToAiReply(ARGS);
    expect(h.generateReply).not.toHaveBeenCalled();
    expect(h.engineSendText).not.toHaveBeenCalled();
    expect(h.sendTypingIndicator).not.toHaveBeenCalled();
  });

  it("does not send when the atomic slot claim loses the race", async () => {
    h.state.claim = false;
    await dispatchInboundToAiReply(ARGS);
    expect(h.claimAiReplySlot).toHaveBeenCalledTimes(1);
    expect(h.engineSendText).not.toHaveBeenCalled();
  });

  it("skips when the slot claim is refused after a human takeover", async () => {
    h.state.claim = false;
    await dispatchInboundToAiReply(ARGS);
    expect(h.generateReply).toHaveBeenCalledTimes(1);
    expect(h.claimAiReplySlot).toHaveBeenCalledTimes(1);
    expect(h.engineSendText).not.toHaveBeenCalled();
  });

  it("leaves the reply to the newer run when another inbound arrived", async () => {
    h.state.latestInbound = [{ messageId: "wamid.inbound-2" }];
    await dispatchInboundToAiReply(ARGS);
    expect(h.claimAiReplySlot).not.toHaveBeenCalled();
    expect(h.engineSendText).not.toHaveBeenCalled();
  });

  it("replies when the triggering inbound is still the latest", async () => {
    h.state.latestInbound = [{ messageId: "wamid.inbound-1" }];
    await dispatchInboundToAiReply(ARGS);
    expect(h.engineSendText).toHaveBeenCalledTimes(1);
  });

  it("skips when AI is off / not configured", async () => {
    h.loadAiConfig.mockResolvedValue(null);
    await dispatchInboundToAiReply(ARGS);
    expect(h.generateReply).not.toHaveBeenCalled();
    expect(h.engineSendText).not.toHaveBeenCalled();
  });

  it("skips when auto-reply is disabled for the account", async () => {
    h.loadAiConfig.mockResolvedValue(aiConfig({ autoReplyEnabled: false }));
    await dispatchInboundToAiReply(ARGS);
    expect(h.engineSendText).not.toHaveBeenCalled();
  });

  it("skips when a human agent is assigned", async () => {
    h.state.conv = {
      assignedAgentId: "agent-9",
      aiAutoreplyDisabled: false,
      aiReplyCount: 0,
    };
    await dispatchInboundToAiReply(ARGS);
    expect(h.engineSendText).not.toHaveBeenCalled();
    expect(h.sendTypingIndicator).not.toHaveBeenCalled();
  });

  it("skips when auto-reply was disabled on this conversation", async () => {
    h.state.conv = {
      assignedAgentId: null,
      aiAutoreplyDisabled: true,
      aiReplyCount: 0,
    };
    await dispatchInboundToAiReply(ARGS);
    expect(h.engineSendText).not.toHaveBeenCalled();
  });

  it("skips when the per-conversation cap is reached", async () => {
    h.state.conv = {
      assignedAgentId: null,
      aiAutoreplyDisabled: false,
      aiReplyCount: 3,
    };
    await dispatchInboundToAiReply(ARGS);
    expect(h.engineSendText).not.toHaveBeenCalled();
  });

  it("skips when there is nothing to reply to", async () => {
    h.buildConversationContext.mockResolvedValue([]);
    await dispatchInboundToAiReply(ARGS);
    expect(h.generateReply).not.toHaveBeenCalled();
    expect(h.engineSendText).not.toHaveBeenCalled();
    expect(h.sendTypingIndicator).not.toHaveBeenCalled();
  });
});

describe("dispatchInboundToAiReply — typing indicator (#527)", () => {
  it('shows "typing…" on the inbound wamid before calling the LLM', async () => {
    await dispatchInboundToAiReply(ARGS);
    expect(h.loadAccountMetaCredentials).toHaveBeenCalledWith(
      expect.anything(),
      "acct-1",
    );
    expect(h.sendTypingIndicator).toHaveBeenCalledTimes(1);
    expect(h.sendTypingIndicator).toHaveBeenCalledWith({
      phoneNumberId: "pn-1",
      accessToken: "tok",
      messageId: "wamid.inbound-1",
    });
    const typingOrder = h.sendTypingIndicator.mock.invocationCallOrder[0];
    const llmOrder = h.generateReply.mock.invocationCallOrder[0];
    expect(typingOrder).toBeLessThan(llmOrder);
    expect(h.engineSendText).toHaveBeenCalledTimes(1);
  });

  it("passes conversation whatsappConfigId when loading typing credentials", async () => {
    h.state.conv = {
      assignedAgentId: null,
      aiAutoreplyDisabled: false,
      aiReplyCount: 0,
      whatsappConfigId: "cfg-2",
    };
    await dispatchInboundToAiReply(ARGS);
    expect(h.loadAccountMetaCredentials).toHaveBeenCalledWith(
      expect.anything(),
      "acct-1",
      "cfg-2",
    );
  });

  it("still sends the reply when the indicator request fails", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    h.sendTypingIndicator.mockRejectedValue(new Error("Meta API error: 400"));
    await dispatchInboundToAiReply(ARGS);
    expect(h.generateReply).toHaveBeenCalledTimes(1);
    expect(h.engineSendText).toHaveBeenCalledWith(
      expect.objectContaining({ conversationId: "conv-1", text: "Hello!" }),
    );
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining("typing indicator failed"),
      expect.any(Error),
    );
    warn.mockRestore();
  });

  it("still sends the reply when the WhatsApp credentials cannot be loaded", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    h.loadAccountMetaCredentials.mockRejectedValue(
      new Error("WhatsApp not configured for this account"),
    );
    await dispatchInboundToAiReply(ARGS);
    expect(h.sendTypingIndicator).not.toHaveBeenCalled();
    expect(h.engineSendText).toHaveBeenCalledTimes(1);
    warn.mockRestore();
  });

  it("skips the indicator when no inbound wamid is supplied", async () => {
    const { inboundMessageId: _omit, ...legacyArgs } = ARGS;
    void _omit;
    await dispatchInboundToAiReply(legacyArgs);
    expect(h.sendTypingIndicator).not.toHaveBeenCalled();
    expect(h.loadAccountMetaCredentials).not.toHaveBeenCalled();
    expect(h.engineSendText).toHaveBeenCalledTimes(1);
  });

  it("does not fire when a gate short-circuits before the LLM", async () => {
    h.loadAiConfig.mockResolvedValue(aiConfig({ autoReplyEnabled: false }));
    await dispatchInboundToAiReply(ARGS);
    expect(h.sendTypingIndicator).not.toHaveBeenCalled();
    expect(h.loadAccountMetaCredentials).not.toHaveBeenCalled();
  });
});

describe("dispatchInboundToAiReply — handoff", () => {
  it("disables auto-reply, writes a summary, and does not send on handoff", async () => {
    h.generateReply.mockResolvedValue({ text: "", handoff: true });
    await dispatchInboundToAiReply(ARGS);
    expect(h.engineSendText).not.toHaveBeenCalled();
    expect(h.claimAiReplySlot).not.toHaveBeenCalled();
    expect(h.state.updatePayload).toMatchObject({ aiAutoreplyDisabled: true });
    expect(h.state.updatePayload?.aiHandoffSummary).toContain(
      "AI agent handed off",
    );
    expect(h.assignConversation).not.toHaveBeenCalled();
    expect(h.publishRealtimeEvent).toHaveBeenCalledWith(
      "acct-1",
      expect.objectContaining({ table: "conversations", eventType: "UPDATE" }),
    );
  });

  it("routes to the configured handoff agent on handoff via assignConversation", async () => {
    h.loadAiConfig.mockResolvedValue(aiConfig({ handoffAgentId: "agent-7" }));
    h.generateReply.mockResolvedValue({ text: "", handoff: true });
    await dispatchInboundToAiReply(ARGS);
    expect(h.assignConversation).toHaveBeenCalledWith(expect.anything(), {
      accountId: "acct-1",
      conversationId: "conv-1",
      assigneeUserId: "agent-7",
    });
  });

  it("does not assign when thread already has an assigned agent", async () => {
    h.loadAiConfig.mockResolvedValue(aiConfig({ handoffAgentId: "agent-7" }));
    h.generateReply.mockResolvedValue({ text: "", handoff: true });
    // Simulate another agent claiming the thread concurrently right before the update
    h.state.conv = {
      assignedAgentId: null,
      aiAutoreplyDisabled: false,
      aiReplyCount: 0,
    };
    await dispatchInboundToAiReply(ARGS);
    expect(h.assignConversation).toHaveBeenCalledTimes(1);
  });
});

describe("dispatchInboundToAiReply — per-number agent scoping", () => {
  it("enables auto-reply via per-number override when workspace auto-reply is off", async () => {
    h.loadAiConfig.mockResolvedValue(aiConfig({ autoReplyEnabled: false }));
    h.state.conv = {
      assignedAgentId: null,
      aiAutoreplyDisabled: false,
      aiReplyCount: 0,
      whatsappConfigId: "cfg-1",
    };
    h.loadNumberAgent.mockResolvedValue({
      enabled: true,
      inheritPrompt: false,
      systemPrompt: "Number-specific prompt",
      autoReplyEnabled: true,
      autoReplyMaxPerConversation: 2,
      handoffAgentId: null,
    });

    await dispatchInboundToAiReply(ARGS);
    expect(h.engineSendText).toHaveBeenCalledTimes(1);
    const systemPrompt = h.generateReply.mock.calls[0][0].systemPrompt as string;
    expect(systemPrompt).toContain("Number-specific prompt");
    expect(h.retrieveKnowledge).toHaveBeenCalledWith(
      expect.anything(),
      "acct-1",
      expect.anything(),
      "hi",
      5,
      "cfg-1",
    );
  });

  it("suppresses auto-reply when the per-number agent has enabled=false", async () => {
    h.state.conv = {
      assignedAgentId: null,
      aiAutoreplyDisabled: false,
      aiReplyCount: 0,
      whatsappConfigId: "cfg-1",
    };
    h.loadNumberAgent.mockResolvedValue({
      enabled: false,
      inheritPrompt: true,
      systemPrompt: null,
      autoReplyEnabled: true,
      autoReplyMaxPerConversation: 3,
      handoffAgentId: null,
    });

    await dispatchInboundToAiReply(ARGS);
    expect(h.generateReply).not.toHaveBeenCalled();
    expect(h.engineSendText).not.toHaveBeenCalled();
  });

  it("does not stand down for an automation scoped to a different number", async () => {
    h.state.conv = {
      assignedAgentId: null,
      aiAutoreplyDisabled: false,
      aiReplyCount: 0,
      whatsappConfigId: "cfg-1",
    };
    h.state.autoResponders = [
      {
        id: "auto-other",
        appliesToAllNumbers: false,
        whatsappConfigIds: ["cfg-other"],
      },
    ];

    await dispatchInboundToAiReply(ARGS);
    expect(h.engineSendText).toHaveBeenCalledTimes(1);
  });
});
