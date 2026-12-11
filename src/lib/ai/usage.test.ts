import { describe, it, expect, vi } from "vitest";
import type { Db } from "@/db";
import { aiUsageLog } from "@/db/schema";
import { logAiUsage } from "./usage";

function fakeDb(shouldThrow = false) {
  const values = vi.fn(async () => {
    if (shouldThrow) throw new Error("boom");
    return undefined;
  });
  const insert = vi.fn(() => ({ values }));
  const db = { insert } as unknown as Db;
  return { db, insert, values };
}

describe("logAiUsage", () => {
  it("inserts a row mapping normalized usage to the log columns", async () => {
    const { db, insert, values } = fakeDb();
    await logAiUsage(db, {
      accountId: "acct-1",
      conversationId: "conv-1",
      mode: "auto_reply",
      provider: "anthropic",
      model: "claude-x",
      usage: { promptTokens: 30, completionTokens: 6, totalTokens: 36 },
    });
    expect(insert).toHaveBeenCalledWith(aiUsageLog);
    expect(values).toHaveBeenCalledWith({
      accountId: "acct-1",
      conversationId: "conv-1",
      mode: "auto_reply",
      provider: "anthropic",
      model: "claude-x",
      promptTokens: 30,
      completionTokens: 6,
      totalTokens: 36,
    });
  });

  it("is a no-op when the provider reported no usage", async () => {
    const { db, insert } = fakeDb();
    await logAiUsage(db, {
      accountId: "acct-1",
      conversationId: null,
      mode: "draft",
      provider: "openai",
      model: "gpt-x",
      usage: null,
    });
    expect(insert).not.toHaveBeenCalled();
  });

  it("never throws when the insert errors", async () => {
    const { db } = fakeDb(true);
    await expect(
      logAiUsage(db, {
        accountId: "acct-1",
        conversationId: "conv-1",
        mode: "draft",
        provider: "openai",
        model: "gpt-x",
        usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2 },
      }),
    ).resolves.toBeUndefined();
  });
});
