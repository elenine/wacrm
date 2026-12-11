import { describe, expect, it } from "vitest";
import type { Db } from "@/db";
import { contacts, tags } from "@/db/schema/crm";
import { addContactTagIfAbsent, removeContactTag } from "./tag-write";

interface FakeOptions {
  contact?: { id: string } | null;
  tag?: { id: string } | null;
  insertRows?: { id: string }[];
  insertError?: Error | { code?: string; message: string } | null;
}

function fakeDb(options: FakeOptions = {}): Db {
  const contact =
    options.contact === undefined ? { id: "contact-1" } : options.contact;
  const tag = options.tag === undefined ? { id: "tag-1" } : options.tag;

  return {
    select: () => ({
      from: (table: unknown) => ({
        where: () => ({
          limit: async () => {
            if (table === contacts) return contact ? [contact] : [];
            if (table === tags) return tag ? [tag] : [];
            return [];
          },
        }),
      }),
    }),
    insert: () => ({
      values: () => ({
        onConflictDoNothing: () => ({
          returning: async () => {
            if (options.insertError) throw options.insertError;
            return options.insertRows ?? [{ id: "join-1" }];
          },
        }),
      }),
    }),
    delete: () => ({
      where: async () => undefined,
    }),
  } as unknown as Db;
}

const input = {
  accountId: "account-1",
  contactId: "11111111-1111-4111-8111-111111111111",
  tagId: "22222222-2222-4222-8222-222222222222",
};

describe("addContactTagIfAbsent", () => {
  it("returns true only when the join row was inserted", async () => {
    await expect(addContactTagIfAbsent(fakeDb(), input)).resolves.toBe(true);
  });

  it("returns false when conflict do nothing returns no rows", async () => {
    await expect(
      addContactTagIfAbsent(fakeDb({ insertRows: [] }), input),
    ).resolves.toBe(false);
  });

  it("treats a unique violation as an idempotent duplicate", async () => {
    const db = fakeDb({
      insertError: { code: "23505", message: "duplicate key" },
    });
    await expect(addContactTagIfAbsent(db, input)).resolves.toBe(false);
  });

  it("refuses contacts and tags outside the account", async () => {
    await expect(
      addContactTagIfAbsent(fakeDb({ contact: null }), input),
    ).rejects.toMatchObject({ status: 404 });
    await expect(
      addContactTagIfAbsent(fakeDb({ tag: null }), input),
    ).rejects.toMatchObject({ status: 404 });
  });

  it("rejects a non-UUID contact or tag id with 400 before querying", async () => {
    const db = {
      select: () => {
        throw new Error("should not query");
      },
    } as unknown as Db;
    await expect(
      addContactTagIfAbsent(db, { ...input, tagId: "not-a-uuid" }),
    ).rejects.toMatchObject({ status: 400 });
    await expect(
      addContactTagIfAbsent(db, { ...input, contactId: "contact-1" }),
    ).rejects.toMatchObject({ status: 400 });
    await expect(
      removeContactTag(db, { ...input, tagId: "x'),(or" }),
    ).rejects.toMatchObject({ status: 400 });
  });

  it("surfaces non-duplicate insert failures", async () => {
    const db = fakeDb({
      insertError: new Error("permission denied"),
    });
    await expect(addContactTagIfAbsent(db, input)).rejects.toThrow(
      "Failed to add contact tag: permission denied",
    );
  });
});
