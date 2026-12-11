import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "@/lib/api/v1/respond";

const lookup = vi.hoisted(() => ({
  rows: [] as unknown[],
  error: null as Error | null,
}));

vi.mock("@/db", () => ({
  getDb: () => ({
    select: () => ({
      from: () => ({
        where: () => ({
          limit: async () => {
            if (lookup.error) throw lookup.error;
            return lookup.rows;
          },
        }),
      }),
    }),
  }),
}));

const { findActiveKeyByHash } = await import("./store");

const dbRow = {
  id: "key-1",
  accountId: "acct-1",
  createdBy: null,
  name: "Key",
  scopes: ["contacts:read"],
  expiresAt: null as Date | null,
  revokedAt: null as Date | null,
};

beforeEach(() => {
  lookup.rows = [];
  lookup.error = null;
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("findActiveKeyByHash", () => {
  it("returns the mapped row for an active key", async () => {
    lookup.rows = [dbRow];
    await expect(findActiveKeyByHash("h")).resolves.toEqual({
      id: "key-1",
      account_id: "acct-1",
      created_by: null,
      name: "Key",
      scopes: ["contacts:read"],
      expires_at: null,
      revoked_at: null,
    });
  });

  it("returns null when no key matches", async () => {
    await expect(findActiveKeyByHash("h")).resolves.toBeNull();
  });

  it("returns null for a revoked key", async () => {
    lookup.rows = [{ ...dbRow, revokedAt: new Date("2026-01-01T00:00:00Z") }];
    await expect(findActiveKeyByHash("h")).resolves.toBeNull();
  });

  it("returns null for an expired key", async () => {
    lookup.rows = [{ ...dbRow, expiresAt: new Date(Date.now() - 60_000) }];
    await expect(findActiveKeyByHash("h")).resolves.toBeNull();
  });

  it("throws a 503 ApiError when the lookup fails", async () => {
    lookup.error = new Error("connection refused");
    const err = await findActiveKeyByHash("h").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect((err as ApiError).status).toBe(503);
    expect((err as ApiError).code).toBe("unavailable");
  });
});
