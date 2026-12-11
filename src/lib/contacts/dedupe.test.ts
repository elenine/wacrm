import { describe, expect, it } from "vitest";
import type { Db } from "@/db";
import {
  dedupeByPhone,
  findExistingContact,
  isExactMatch,
  isUniqueViolation,
  normalizeKey,
  normalizePhoneKey,
  pickBestPhoneMatch,
} from "./dedupe";

describe("normalizeKey", () => {
  it("strips every non-digit", () => {
    expect(normalizeKey("+1 (555) 123-4567")).toBe("15551234567");
    expect(normalizeKey("15551234567")).toBe("15551234567");
    expect(normalizePhoneKey("+1 (555) 123-4567")).toBe("15551234567");
  });

  it("collapses different formats of the same number to one key", () => {
    expect(normalizeKey("+44 7911 123456")).toBe(normalizeKey("447911123456"));
  });
});

describe("isExactMatch", () => {
  it("treats different formatting of the same digits as exact", () => {
    expect(isExactMatch({ id: "1", phone: "+1 555-123-4567" }, "15551234567")).toBe(
      true,
    );
  });

  it("is false for a trunk-variant (fuzzy) match", () => {
    expect(isExactMatch({ id: "1", phone: "37063949836" }, "370063949836")).toBe(
      false,
    );
  });
});

describe("isUniqueViolation", () => {
  it("detects Postgres 23505 directly or on Drizzle cause", () => {
    expect(isUniqueViolation({ code: "23505" })).toBe(true);
    expect(isUniqueViolation({ cause: { code: "23505" } })).toBe(true);
  });
  it("is false for other errors / non-objects", () => {
    expect(isUniqueViolation({ code: "23502" })).toBe(false);
    expect(isUniqueViolation({ cause: { code: "23502" } })).toBe(false);
    expect(isUniqueViolation(null)).toBe(false);
    expect(isUniqueViolation("boom")).toBe(false);
  });
});

describe("dedupeByPhone", () => {
  it("keeps the first occurrence and counts in-file duplicates", () => {
    const { unique, duplicates } = dedupeByPhone([
      { phone: "+1 555-1111", name: "A" },
      { phone: "+1 (555) 1111", name: "B" },
      { phone: "+1 555-2222", name: "C" },
    ]);
    expect(unique.map((r) => r.name)).toEqual(["A", "C"]);
    expect(duplicates).toBe(1);
  });

  it("drops rows without a leading + (no country code), counted as invalid", () => {
    const { unique, duplicates, invalid } = dedupeByPhone([
      { phone: "4155551212", name: "national" },
      { phone: "+14155551212", name: "international" },
      { phone: "14155551212", name: "digits with CC but no +" },
    ]);
    expect(unique.map((r) => r.name)).toEqual(["international"]);
    expect(duplicates).toBe(0);
    expect(invalid).toBe(2);
  });

  it("drops rows with no digits, counted as invalid rather than duplicate", () => {
    const { unique, duplicates, invalid } = dedupeByPhone([
      { phone: "   " },
      { phone: "+1 555-3333" },
    ]);
    expect(unique).toHaveLength(1);
    expect(duplicates).toBe(0);
    expect(invalid).toBe(1);
  });
});

describe("findExistingContact", () => {
  function stubDb(rows: Array<{ id: string; phone: string }>) {
    let queries = 0;
    const db = {
      select: () => ({
        from: () => ({
          where: async () => {
            queries++;
            return rows.map((r) => ({
              id: r.id,
              userId: "user-1",
              accountId: "acct",
              phone: r.phone,
              phoneNormalized: r.phone.replace(/\D/g, ""),
              waUserId: null,
              waParentUserId: null,
              waUsername: null,
              name: null,
              email: null,
              company: null,
              avatarUrl: null,
              preferredLanguage: null,
              languagePromptedAt: null,
              createdAt: new Date(0),
              updatedAt: new Date(0),
            }));
          },
        }),
      }),
    } as unknown as Db;
    return { db, getQueries: () => queries };
  }

  it("returns a trunk-variant match via phonesMatch", async () => {
    const { db } = stubDb([{ id: "c1", phone: "37063949836" }]);
    const hit = await findExistingContact(db, "acct", "+370 063 949 836");
    expect(hit?.id).toBe("c1");
  });

  it("prefers the exact contact over an earlier trunk-variant candidate", async () => {
    const { db } = stubDb([
      { id: "fuzzy", phone: "370063949836" },
      { id: "exact", phone: "37063949836" },
    ]);
    const hit = await findExistingContact(db, "acct", "+37063949836");
    expect(hit?.id).toBe("exact");
  });

  it("does not return a Chicago contact for a New York number", async () => {
    const { db } = stubDb([{ id: "nyc", phone: "12125551234" }]);
    expect(await findExistingContact(db, "acct", "+13125551234")).toBeNull();
  });

  it("does not return a +1 contact for a +44 number with the same subscriber digits", async () => {
    const { db } = stubDb([{ id: "us", phone: "12125551234" }]);
    expect(await findExistingContact(db, "acct", "+442125551234")).toBeNull();
  });

  it("returns null when no candidate matches", async () => {
    const { db } = stubDb([{ id: "c1", phone: "15559999999" }]);
    const hit = await findExistingContact(db, "acct", "+1 555-123-4567");
    expect(hit).toBeNull();
  });

  it("returns null for an empty phone without querying", async () => {
    const { db, getQueries } = stubDb([{ id: "c1", phone: "15551234567" }]);
    expect(await findExistingContact(db, "acct", "   ")).toBeNull();
    expect(getQueries()).toBe(0);
  });
});

describe("pickBestPhoneMatch", () => {
  it("maps an inbound number without trunk 0 to a contact stored with it", () => {
    const hit = pickBestPhoneMatch(
      [{ id: "stored", phone: "370063949836" }],
      "37063949836",
    );
    expect(hit?.id).toBe("stored");
  });

  it("maps an inbound number with trunk 0 to a contact stored without it", () => {
    const hit = pickBestPhoneMatch(
      [{ id: "stored", phone: "37063949836" }],
      "370063949836",
    );
    expect(hit?.id).toBe("stored");
  });

  it("returns null for numbers that only share the last 8 digits", () => {
    expect(
      pickBestPhoneMatch([{ id: "nyc", phone: "12125551234" }], "13125551234"),
    ).toBeNull();
  });
});
