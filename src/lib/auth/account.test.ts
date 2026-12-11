import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ResolvedSession } from "./session";

const state = vi.hoisted(() => ({
  session: null as ResolvedSession | null,
  rows: [] as unknown[],
  fakeDb: { __isMockDb: true },
}));

vi.mock("./session", () => ({
  resolveSession: vi.fn(async () => state.session),
}));

vi.mock("@/db", () => ({
  getDb: () => ({
    ...state.fakeDb,
    select: () => ({
      from: () => ({
        innerJoin: () => ({
          innerJoin: () => ({
            where: () => ({
              limit: async () => state.rows,
            }),
          }),
        }),
      }),
    }),
  }),
}));

const {
  getCurrentAccount,
  requireRole,
  UnauthorizedError,
  ForbiddenError,
} = await import("./account");

const baseRow = {
  userId: "user-1",
  userEmail: "jane@acme.test",
  emailVerifiedAt: new Date("2026-01-01T00:00:00Z"),
  userCreatedAt: new Date("2026-01-01T00:00:00Z"),
  profileId: "prof-1",
  fullName: "Jane Doe",
  profileEmail: "jane@acme.test",
  avatarUrl: null,
  legacyRole: "user",
  betaFeatures: [],
  accountId: "acct-1",
  accountRole: "owner",
  accountName: "Acme",
  defaultCurrency: "USD",
  replyTargetMinutes: 5,
};

beforeEach(() => {
  state.session = { userId: "user-1", sessionId: "sess-1" };
  state.rows = [];
});

afterEach(() => {
  vi.clearAllMocks();
});

describe("getCurrentAccount", () => {
  it("resolves user, profile, and account context from session + Drizzle query", async () => {
    state.rows = [baseRow];

    const ctx = await getCurrentAccount(new Request("https://app.test/api/me"));

    expect(ctx).toMatchObject({
      userId: "user-1",
      sessionId: "sess-1",
      accountId: "acct-1",
      role: "owner",
      account: {
        id: "acct-1",
        name: "Acme",
        default_currency: "USD",
        reply_target_minutes: 5,
      },
      profile: {
        id: "prof-1",
        user_id: "user-1",
        full_name: "Jane Doe",
        account_id: "acct-1",
        account_role: "owner",
      },
      user: {
        id: "user-1",
        email: "jane@acme.test",
        email_verified_at: "2026-01-01T00:00:00.000Z",
      },
    });
  });

  it("throws UnauthorizedError when there is no valid session", async () => {
    state.session = null;
    await expect(
      getCurrentAccount(new Request("https://app.test/api/me")),
    ).rejects.toBeInstanceOf(UnauthorizedError);
  });

  it("throws ForbiddenError when the user has no linked profile/account", async () => {
    state.rows = [];
    await expect(
      getCurrentAccount(new Request("https://app.test/api/me")),
    ).rejects.toThrow("Profile is not linked to an account");
  });

  it("throws ForbiddenError when the stored account role is unknown", async () => {
    state.rows = [{ ...baseRow, accountRole: "superadmin" }];
    const err = await getCurrentAccount(
      new Request("https://app.test/api/me"),
    ).catch((e) => e);
    expect(err).toBeInstanceOf(ForbiddenError);
    expect((err as Error).message).toBe("Unknown account role: superadmin");
  });
});

describe("requireRole", () => {
  it("allows callers whose role meets or exceeds the minimum", async () => {
    state.rows = [{ ...baseRow, accountRole: "admin" }];
    const ctx = await requireRole(
      new Request("https://app.test/api/me"),
      "agent",
    );
    expect(ctx.role).toBe("admin");
  });

  it("throws ForbiddenError when caller role is below the minimum", async () => {
    state.rows = [{ ...baseRow, accountRole: "viewer" }];
    await expect(
      requireRole(new Request("https://app.test/api/me"), "agent"),
    ).rejects.toBeInstanceOf(ForbiddenError);
  });
});
