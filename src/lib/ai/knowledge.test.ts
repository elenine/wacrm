import { describe, it, expect, vi, beforeEach } from "vitest";
import type { SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import type { Db } from "@/db";

const pgDialect = new PgDialect();

const h = vi.hoisted(() => ({ embedTexts: vi.fn() }));
vi.mock("./embeddings", () => ({
  embedTexts: h.embedTexts,
  toVectorLiteral: (v: number[]) => `[${v.join(",")}]`,
}));

import { retrieveKnowledge, ingestDocument } from "./knowledge";

interface FakeState {
  semantic: { id: string; content: string }[];
  fts: { id: string; content: string }[];
  chunkCount: number;
  rpcCalls: string[];
  inserted: Record<string, unknown>[] | null;
  deletedIds: string[] | null;
  existingChunkIds: string[];
  events: string[];
  insertError: unknown;
}

function extractSqlText(query: unknown): string {
  const chunks = (query as { queryChunks?: Array<{ value?: string[] }> })
    ?.queryChunks;
  if (!Array.isArray(chunks)) return "";
  return chunks
    .map((c) => (Array.isArray(c?.value) ? c.value.join("") : ""))
    .join("");
}

function makeDb() {
  const state: FakeState = {
    semantic: [],
    fts: [],
    chunkCount: 5,
    rpcCalls: [],
    inserted: null,
    deletedIds: null,
    existingChunkIds: ["old-1", "old-2"],
    events: [],
    insertError: null,
  };

  const db = {
    execute: async (query: unknown) => {
      const text = extractSqlText(query);
      if (text.includes("match_ai_knowledge_semantic_scoped")) {
        state.rpcCalls.push("match_ai_knowledge_semantic_scoped");
        return { rows: state.semantic };
      }
      if (text.includes("match_ai_knowledge_semantic")) {
        state.rpcCalls.push("match_ai_knowledge_semantic");
        return { rows: state.semantic };
      }
      if (text.includes("match_ai_knowledge_fts_scoped")) {
        state.rpcCalls.push("match_ai_knowledge_fts_scoped");
        return { rows: state.fts };
      }
      if (text.includes("match_ai_knowledge_fts")) {
        state.rpcCalls.push("match_ai_knowledge_fts");
        return { rows: state.fts };
      }
      return { rows: [] };
    },
    select: () => ({
      from: () => ({
        where: () => {
          state.events.push("list");
          const rows = state.existingChunkIds.map((id) => ({ id }));
          return Object.assign(Promise.resolve(rows), {
            limit: async () => (state.chunkCount > 0 ? [{ id: "c-1" }] : []),
          });
        },
      }),
    }),
    delete: () => ({
      where: async (cond: unknown) => {
        state.events.push("delete");
        const { params } = pgDialect.sqlToQuery(cond as SQL);
        const ids = params.filter((v): v is string => typeof v === "string");
        if (ids.length > 0) {
          state.deletedIds = [...(state.deletedIds ?? []), ...ids];
        }
      },
    }),
    insert: () => ({
      values: async (rows: Record<string, unknown>[]) => {
        state.events.push("insert");
        if (state.insertError) throw state.insertError;
        state.inserted = rows;
      },
    }),
  };

  return { db: db as unknown as Db, state };
}

beforeEach(() => {
  h.embedTexts.mockReset();
  h.embedTexts.mockImplementation(async (_key: string, inputs: string[]) =>
    inputs.map((_, i) => [i, i]),
  );
});

describe("retrieveKnowledge", () => {
  it("returns [] for an empty query without touching the DB", async () => {
    const { db, state } = makeDb();
    expect(
      await retrieveKnowledge(db, "acct", { embeddingsApiKey: null }, "  "),
    ).toEqual([]);
    expect(state.rpcCalls).toEqual([]);
  });

  it("short-circuits (no embed, no RPC) when the KB is empty", async () => {
    const { db, state } = makeDb();
    state.chunkCount = 0;
    const out = await retrieveKnowledge(
      db,
      "acct",
      { embeddingsApiKey: "sk-x" },
      "q",
    );
    expect(out).toEqual([]);
    expect(h.embedTexts).not.toHaveBeenCalled();
    expect(state.rpcCalls).toEqual([]);
  });

  it("uses lexical FTS only when there is no embeddings key", async () => {
    const { db, state } = makeDb();
    state.fts = [{ id: "f1", content: "F1" }];
    const out = await retrieveKnowledge(
      db,
      "acct",
      { embeddingsApiKey: null },
      "q",
    );
    expect(out).toEqual(["F1"]);
    expect(state.rpcCalls).toEqual(["match_ai_knowledge_fts"]);
    expect(h.embedTexts).not.toHaveBeenCalled();
  });

  it("uses semantic search when an embeddings key is present", async () => {
    const { db, state } = makeDb();
    state.semantic = [
      { id: "s1", content: "S1" },
      { id: "s2", content: "S2" },
      { id: "s3", content: "S3" },
    ];
    const out = await retrieveKnowledge(
      db,
      "acct",
      { embeddingsApiKey: "sk-x" },
      "q",
      3,
    );
    expect(out).toEqual(["S1", "S2", "S3"]);
    expect(h.embedTexts).toHaveBeenCalledTimes(1);
    expect(state.rpcCalls).toEqual(["match_ai_knowledge_semantic"]);
  });

  it("tops up with FTS and dedupes when semantic is short", async () => {
    const { db, state } = makeDb();
    state.semantic = [
      { id: "s1", content: "S1" },
      { id: "s2", content: "S2" },
    ];
    state.fts = [
      { id: "s2", content: "S2-dup" },
      { id: "f1", content: "F1" },
    ];
    const out = await retrieveKnowledge(
      db,
      "acct",
      { embeddingsApiKey: "sk-x" },
      "q",
      3,
    );
    expect(out).toEqual(["S1", "S2", "F1"]);
    expect(state.rpcCalls).toEqual([
      "match_ai_knowledge_semantic",
      "match_ai_knowledge_fts",
    ]);
  });

  it("calls the scoped RPCs when whatsappConfigId is provided", async () => {
    const { db, state } = makeDb();
    state.semantic = [{ id: "s1", content: "S1" }];
    state.fts = [{ id: "f1", content: "F1" }];
    const out = await retrieveKnowledge(
      db,
      "acct",
      { embeddingsApiKey: "sk-x" },
      "q",
      3,
      "cfg-1",
    );
    expect(out).toEqual(["S1", "F1"]);
    expect(state.rpcCalls).toEqual([
      "match_ai_knowledge_semantic_scoped",
      "match_ai_knowledge_fts_scoped",
    ]);
  });
});

describe("ingestDocument", () => {
  it("embeds chunks when a key is present", async () => {
    const { db, state } = makeDb();
    const result = await ingestDocument(
      db,
      "acct",
      { embeddingsApiKey: "sk-x" },
      "doc-1",
      "hello world",
    );
    expect(result).toEqual({ keywordOnly: false, embedError: null });
    expect(h.embedTexts).toHaveBeenCalledTimes(1);
    expect(state.deletedIds).toEqual(["old-1", "old-2"]);
    expect(state.inserted).toHaveLength(1);
    expect(state.inserted![0].embedding).toEqual([0, 0]);
    expect(state.inserted![0].accountId).toBe("acct");
  });

  it("stores chunks without embeddings when there is no key", async () => {
    const { db, state } = makeDb();
    await ingestDocument(
      db,
      "acct",
      { embeddingsApiKey: null },
      "doc-1",
      "hello world",
    );
    expect(h.embedTexts).not.toHaveBeenCalled();
    expect(state.inserted![0].embedding).toBeNull();
  });

  it("deletes existing chunks and inserts nothing for empty content", async () => {
    const { db, state } = makeDb();
    await ingestDocument(
      db,
      "acct",
      { embeddingsApiKey: "sk-x" },
      "doc-1",
      "   ",
    );
    expect(state.deletedIds).toEqual(["old-1", "old-2"]);
    expect(state.inserted).toBeNull();
    expect(h.embedTexts).not.toHaveBeenCalled();
  });

  it("reports keyword-only success when embedding fails", async () => {
    const { db, state } = makeDb();
    const embedError = new Error("rate limited");
    h.embedTexts.mockRejectedValueOnce(embedError);
    const result = await ingestDocument(
      db,
      "acct",
      { embeddingsApiKey: "sk-x" },
      "doc-1",
      "hello world",
    );
    expect(result).toEqual({ keywordOnly: true, embedError });
    expect(state.inserted).toHaveLength(1);
    expect(state.inserted![0].embedding).toBeNull();
  });

  it("keeps the existing chunks until the embed has finished", async () => {
    const { db, state } = makeDb();
    h.embedTexts.mockImplementationOnce(async () => {
      expect(state.events).toEqual([]);
      throw new Error("timeout");
    });
    await ingestDocument(
      db,
      "acct",
      { embeddingsApiKey: "sk-x" },
      "doc-1",
      "hello world",
    );
    expect(state.events).toEqual(["list", "insert", "delete"]);
  });

  it("keeps the existing chunks when the insert fails", async () => {
    const { db, state } = makeDb();
    state.insertError = new Error("insert failed");
    await expect(
      ingestDocument(
        db,
        "acct",
        { embeddingsApiKey: null },
        "doc-1",
        "hello world",
      ),
    ).rejects.toThrow("insert failed");
    expect(state.deletedIds).toBeNull();
  });

  it("deletes previous chunks in batches", async () => {
    const { db, state } = makeDb();
    state.existingChunkIds = Array.from({ length: 250 }, (_, i) => `old-${i}`);
    await ingestDocument(
      db,
      "acct",
      { embeddingsApiKey: null },
      "doc-1",
      "hello world",
    );
    expect(state.events.filter((e) => e === "delete")).toHaveLength(3);
    expect(state.deletedIds).toHaveLength(250);
  });

  it("propagates whatsappConfigId onto inserted chunks (null when omitted)", async () => {
    const a = makeDb();
    await ingestDocument(a.db, "acct", { embeddingsApiKey: null }, "doc-1", "hello");
    expect(a.state.inserted![0].whatsappConfigId).toBeNull();

    const b = makeDb();
    await ingestDocument(b.db, "acct", { embeddingsApiKey: null }, "doc-2", "hello", "cfg-1");
    expect(b.state.inserted![0].whatsappConfigId).toBe("cfg-1");
  });
});
