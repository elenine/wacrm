import { describe, it, expect, vi } from "vitest";
import type { Db } from "@/db";

vi.mock("@/lib/whatsapp/encryption", () => ({
  decrypt: (v: string) => `plain:${v}`,
}));

import { loadAiConfig } from "./config";

function dbReturning(row: Record<string, unknown> | null): Db {
  const chain = {
    select: () => chain,
    from: () => chain,
    where: () => chain,
    limit: async () => (row ? [row] : []),
  };
  return chain as unknown as Db;
}

const ROW = {
  provider: "openai",
  model: "gpt-x",
  baseUrl: null,
  apiKey: "enc-key",
  systemPrompt: null,
  isActive: false,
  autoReplyEnabled: false,
  autoReplyMaxPerConversation: 3,
  handoffAgentId: null,
  embeddingsApiKey: null,
};

describe("loadAiConfig requireActive", () => {
  it("returns null for an inactive config by default", async () => {
    expect(await loadAiConfig(dbReturning(ROW), "acct")).toBeNull();
  });

  it("returns the config when requireActive is false (Playground path)", async () => {
    const config = await loadAiConfig(dbReturning(ROW), "acct", {
      requireActive: false,
    });
    expect(config).not.toBeNull();
    expect(config!.provider).toBe("openai");
    expect(config!.baseUrl).toBeNull();
    expect(config!.apiKey).toBe("plain:enc-key");
  });

  it("returns null when there is no row", async () => {
    expect(
      await loadAiConfig(dbReturning(null), "acct", { requireActive: false }),
    ).toBeNull();
  });
});
