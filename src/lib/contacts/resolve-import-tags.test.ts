import { describe, expect, it, vi } from "vitest";
import type { Db } from "@/db";
import { contactTags, tags } from "@/db/schema/crm";
import {
  assignImportedContactTags,
  resolveImportTagIds,
} from "./resolve-import-tags";

interface TagRow {
  id: string;
  name: string;
}

function fakeTagsDb(options: {
  lookups: TagRow[][];
  inserted?: TagRow[];
  linksByTagId?: Record<string, string[]>;
  linkUpsertError?: Error;
}) {
  const calls = {
    inserts: [] as unknown[],
    deletedCount: 0,
    events: [] as string[],
    linkUpserts: [] as { contactId: string; tagId: string }[][],
  };
  let lookupIndex = 0;

  const db = {
    select: () => ({
      from: (table: unknown) => ({
        where: () => ({
          orderBy: async () => {
            if (table === tags) {
              return options.lookups[lookupIndex++] ?? [];
            }
            if (table === contactTags) {
              const firstTag = Object.keys(options.linksByTagId ?? {})[0];
              const links = firstTag
                ? (options.linksByTagId?.[firstTag] ?? [])
                : [];
              calls.events.push(`read-links:${firstTag ?? ""}`);
              return links.map((contactId) => ({ contactId }));
            }
            return [];
          },
        }),
      }),
    }),
    insert: (table: unknown) => ({
      values: (rows: unknown) => {
        if (table === tags) {
          calls.inserts.push(rows);
          return {
            returning: async () => options.inserted ?? [],
          };
        }
        if (table === contactTags) {
          return {
            onConflictDoNothing: async () => {
              if (options.linkUpsertError) throw options.linkUpsertError;
              calls.linkUpserts.push(
                rows as { contactId: string; tagId: string }[],
              );
              calls.events.push("upsert-links");
            },
          };
        }
        throw new Error("unexpected table");
      },
    }),
    delete: () => ({
      where: async () => {
        calls.deletedCount++;
        calls.events.push("delete-tag");
      },
    }),
  } as unknown as Db;

  return { db, calls };
}

const params = {
  accountId: "acc",
  userId: "user",
  canCreateTags: true,
};

describe("resolveImportTagIds", () => {
  it("matches existing tags case-insensitively without creating duplicates", async () => {
    const { db, calls } = fakeTagsDb({
      lookups: [[{ id: "t-vip", name: "VIP" }]],
    });

    const result = await resolveImportTagIds(db, {
      ...params,
      tagNames: [" vip ", "VIP"],
    });

    expect(result.tagIdByKey).toEqual(new Map([["vip", "t-vip"]]));
    expect(calls.inserts).toEqual([]);
  });

  it("reports missing names as skipped when the caller cannot create tags", async () => {
    const { db, calls } = fakeTagsDb({ lookups: [[]] });

    const result = await resolveImportTagIds(db, {
      ...params,
      canCreateTags: false,
      tagNames: ["new"],
    });

    expect(result.skippedNames).toEqual(["new"]);
    expect(calls.inserts).toEqual([]);
  });

  it("creates missing tags and keeps the created id when no other copy exists", async () => {
    const { db, calls } = fakeTagsDb({
      lookups: [[], [{ id: "t-new", name: "fresh" }]],
      inserted: [{ id: "t-new", name: "fresh" }],
    });

    const result = await resolveImportTagIds(db, {
      ...params,
      tagNames: ["fresh"],
    });

    expect(result.tagIdByKey.get("fresh")).toBe("t-new");
    expect(calls.inserts).toEqual([
      [{ userId: "user", accountId: "acc", name: "fresh", color: "#3b82f6" }],
    ]);
    expect(calls.deletedCount).toBe(0);
  });

  it("converges on the oldest tag and removes its own copy after losing a concurrent create", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { db, calls } = fakeTagsDb({
      lookups: [
        [],
        [
          { id: "t-winner", name: "Lead" },
          { id: "t-mine", name: "lead" },
        ],
      ],
      inserted: [{ id: "t-mine", name: "lead" }],
    });

    const result = await resolveImportTagIds(db, {
      ...params,
      tagNames: ["lead"],
    });

    expect(result.tagIdByKey.get("lead")).toBe("t-winner");
    expect(calls.deletedCount).toBe(1);
    expect(warn).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  it("moves contacts linked to the losing copy onto the winner before deleting it", async () => {
    const { db, calls } = fakeTagsDb({
      lookups: [
        [],
        [
          { id: "t-winner", name: "Lead" },
          { id: "t-mine", name: "lead" },
        ],
      ],
      inserted: [{ id: "t-mine", name: "lead" }],
      linksByTagId: { "t-mine": ["c-1", "c-2"] },
    });

    await resolveImportTagIds(db, { ...params, tagNames: ["lead"] });

    expect(calls.linkUpserts).toEqual([
      [
        { contactId: "c-1", tagId: "t-winner" },
        { contactId: "c-2", tagId: "t-winner" },
      ],
    ]);
    expect(calls.events).toEqual([
      "read-links:t-mine",
      "upsert-links",
      "delete-tag",
    ]);
  });

  it("keeps the losing copy when its contacts could not be moved", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { db, calls } = fakeTagsDb({
      lookups: [
        [],
        [
          { id: "t-winner", name: "Lead" },
          { id: "t-mine", name: "lead" },
        ],
      ],
      inserted: [{ id: "t-mine", name: "lead" }],
      linksByTagId: { "t-mine": ["c-1"] },
      linkUpsertError: new Error("boom"),
    });

    const result = await resolveImportTagIds(db, {
      ...params,
      tagNames: ["lead"],
    });

    expect(result.tagIdByKey.get("lead")).toBe("t-winner");
    expect(calls.deletedCount).toBe(0);
    expect(warn).toHaveBeenCalledWith(
      "[resolve-import-tags] duplicate tag cleanup failed:",
      "boom",
    );
    warn.mockRestore();
  });

  it("assignImportedContactTags deduplicates per contact and inserts pairs", async () => {
    const { db, calls } = fakeTagsDb({ lookups: [] });
    const count = await assignImportedContactTags(
      db,
      [{ contactId: "c-1", tagNames: ["VIP", "vip", "Missing"] }],
      new Map([["vip", "t-vip"]]),
    );
    expect(count).toBe(1);
    expect(calls.linkUpserts).toEqual([
      [{ contactId: "c-1", tagId: "t-vip" }],
    ]);
  });
});
