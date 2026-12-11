import { describe, it, expect } from "vitest";
import type { Db } from "@/db";
import { buildConversationContext } from "./context";

function fakeDb(rows: unknown[]): Db {
  const chain = {
    select: () => chain,
    from: () => chain,
    where: () => chain,
    orderBy: () => chain,
    limit: async () => rows,
  };
  return chain as unknown as Db;
}

describe("buildConversationContext", () => {
  it("maps senderType to role and returns chronological order", async () => {
    const rows = [
      { senderType: "customer", contentText: "third" },
      { senderType: "agent", contentText: "second" },
      { senderType: "customer", contentText: "first" },
    ];
    const out = await buildConversationContext(fakeDb(rows), "conv-1");
    expect(out).toEqual([
      { role: "user", content: "first" },
      { role: "assistant", content: "second" },
      { role: "user", content: "third" },
    ]);
  });

  it("treats bot messages as assistant", async () => {
    const out = await buildConversationContext(
      fakeDb([{ senderType: "bot", contentText: "auto reply" }]),
      "conv-1",
    );
    expect(out).toEqual([{ role: "assistant", content: "auto reply" }]);
  });

  it("drops empty / whitespace-only messages", async () => {
    const out = await buildConversationContext(
      fakeDb([
        { senderType: "customer", contentText: "   " },
        { senderType: "customer", contentText: null },
        { senderType: "customer", contentText: "real" },
      ]),
      "conv-1",
    );
    expect(out).toEqual([{ role: "user", content: "real" }]);
  });
});
