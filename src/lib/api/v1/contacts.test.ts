import { describe, it, expect, vi, beforeEach } from "vitest";
import type { SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import type { Db } from "@/db";
import { contactTags, tags } from "@/db/schema";

const pgDialect = new PgDialect();

const runAutomationsForTrigger = vi.fn();
vi.mock("@/lib/automations/engine", () => ({
  runAutomationsForTrigger: (...args: unknown[]) =>
    runAutomationsForTrigger(...args),
}));

import {
  serializeContact,
  findOrCreateContact,
  setContactTags,
  addContactTags,
  ContactError,
  contactSearchFilter,
} from "./contacts";

describe("serializeContact", () => {
  it("flattens contact_tags(tags(*)) onto a tags array and nulls missing fields", () => {
    const row = {
      id: "c1",
      phone: "+14155550123",
      name: "Jane",
      email: null,
      company: "Acme",
      avatar_url: null,
      created_at: "2026-01-01T00:00:00Z",
      updated_at: "2026-01-02T00:00:00Z",
      contact_tags: [
        { tags: { id: "t1", name: "vip", color: "#fff" } },
        { tags: null },
      ],
    };
    expect(serializeContact(row)).toEqual({
      id: "c1",
      phone: "+14155550123",
      name: "Jane",
      email: null,
      company: "Acme",
      avatar_url: null,
      tags: [{ id: "t1", name: "vip", color: "#fff" }],
      created_at: "2026-01-01T00:00:00Z",
      updated_at: "2026-01-02T00:00:00Z",
    });
  });

  it("tolerates a row with no contact_tags key", () => {
    const row = {
      id: "c2",
      phone: "+1",
      name: null,
      email: null,
      company: null,
      avatar_url: null,
      created_at: "a",
      updated_at: "b",
    };
    expect(serializeContact(row).tags).toEqual([]);
  });
});

describe("findOrCreateContact", () => {
  const noopDb = {} as Db;

  it("rejects a non-E.164 phone with a 400 ContactError", async () => {
    await expect(
      findOrCreateContact(noopDb, "acc", "user", { phone: "not-a-number" }),
    ).rejects.toMatchObject({ status: 400 });
    await expect(
      findOrCreateContact(noopDb, "acc", "user", { phone: "not-a-number" }),
    ).rejects.toBeInstanceOf(ContactError);
  });

  it("rejects a number without a leading + before any DB call (#586)", async () => {
    for (const phone of ["4155551212", "14155551212", "+1234567"]) {
      await expect(
        findOrCreateContact(noopDb, "acc", "user", { phone }),
      ).rejects.toMatchObject({ status: 400 });
    }
  });
});

describe("setContactTags", () => {
  function fakeContactTagsDb(currentTagIds: string[]) {
    const added: string[] = [];
    const removed: string[] = [];
    const accountTags = [
      { id: "tag-a", name: "a" },
      { id: "tag-b", name: "b" },
      { id: "tag-c", name: "c" },
    ];

    const db = {
      select: () => ({
        from: (table: unknown) => ({
          where: (cond: unknown) => {
            if (table === tags) {
              return {
                orderBy: async () => accountTags,
              };
            }
            if (table === contactTags) {
              return Promise.resolve(
                currentTagIds.map((tagId) => ({ tagId })),
              );
            }
            void cond;
            return Promise.resolve([]);
          },
        }),
      }),
      delete: () => ({
        where: async (cond: unknown) => {
          const { params } = pgDialect.sqlToQuery(cond as SQL);
          for (const v of params) {
            if (typeof v === "string" && v.startsWith("tag-")) {
              removed.push(v);
            }
          }
        },
      }),
      insert: () => ({
        values: (val: { tagId: string }) => ({
          onConflictDoNothing: () => ({
            returning: async () => {
              added.push(val.tagId);
              return [{ id: `join-${val.tagId}` }];
            },
          }),
        }),
      }),
    } as unknown as Db;

    return { db, added, removed };
  }

  beforeEach(() => {
    runAutomationsForTrigger.mockReset();
    runAutomationsForTrigger.mockResolvedValue(undefined);
  });

  it("only attaches the requested tags and removes unrelated ones (#560)", async () => {
    const { db, added, removed } = fakeContactTagsDb(["tag-c"]);

    await setContactTags(db, "acc", "user", "c1", ["a"]);

    expect(added).toEqual(["tag-a"]);
    expect(removed).toEqual(["tag-c"]);
    expect(runAutomationsForTrigger).toHaveBeenCalledTimes(1);
  });

  it("normalizes requested names (trim, case, empty, dupes)", async () => {
    const { db, added, removed } = fakeContactTagsDb([]);

    await setContactTags(db, "acc", "user", "c1", [
      " A ",
      "a",
      "B",
      "",
      "  ",
    ]);

    expect(added.sort()).toEqual(["tag-a", "tag-b"]);
    expect(removed).toEqual([]);
  });

  it("addContactTags attaches only missing requested tags and removes nothing", async () => {
    const { db, added, removed } = fakeContactTagsDb(["tag-a", "tag-c"]);

    await addContactTags(db, "acc", "user", "c1", ["a", "b"]);

    expect(added).toEqual(["tag-b"]);
    expect(removed).toEqual([]);
  });

  it("clears every tag when passed an empty list", async () => {
    const { db, added, removed } = fakeContactTagsDb(["tag-a", "tag-c"]);

    await setContactTags(db, "acc", "user", "c1", []);

    expect(added).toEqual([]);
    expect(removed.sort()).toEqual(["tag-a", "tag-c"]);
  });
});

describe("contactSearchFilter", () => {
  it("searches the phone column by digits only so a +E.164 query matches", () => {
    expect(contactSearchFilter("+1 (415) 555-1234")).toBe(
      "name.ilike.*+1 415 555-1234*,phone.ilike.*14155551234*",
    );
  });

  it("skips the phone condition when the search has no digits", () => {
    expect(contactSearchFilter("Jane")).toBe("name.ilike.*Jane*");
  });

  it("returns null for a search that sanitizes to nothing", () => {
    expect(contactSearchFilter("  ,()*%  ")).toBeNull();
  });

  it("strips PostgREST delimiters and ilike wildcards from the term", () => {
    expect(contactSearchFilter("a,b)c(d*e%f")).toBe("name.ilike.*abcdef*");
  });

  it("escapes the single-character ilike wildcard", () => {
    expect(contactSearchFilter("jane_doe")).toBe("name.ilike.*jane\\_doe*");
  });
});
