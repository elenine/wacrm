import { getTableName } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import {
  listAccounts,
  parseRegisterArgs,
  registerUser,
  resetUserPassword,
  validateRegistrationInput,
  validateResetPasswordInput,
} from "../../../scripts/register-user-core.mjs";

const VALID_ACCOUNT_ID = "11111111-1111-4111-8111-111111111111";
const PERSONAL_ACCOUNT_ID = "22222222-2222-4222-8222-222222222222";
const CREATED_USER_ID = "33333333-3333-4333-8333-333333333333";

function tableName(table: unknown): string {
  try {
    return getTableName(table as Parameters<typeof getTableName>[0]);
  } catch {
    return String(table);
  }
}

function createFakeDrizzleDb(options?: {
  existingUser?: { id: string; email?: string } | null;
  targetAccount?: { id: string; name: string } | null;
  accounts?: Array<{
    id: string;
    name: string;
    ownerUserId: string;
    createdAt: Date;
  }>;
  whatsappConfigs?: Array<{ id: string }>;
  revokedSessions?: Array<{ id: string }>;
}) {
  const insertedUsers: Array<Record<string, unknown>> = [];
  const insertedAccounts: Array<Record<string, unknown>> = [];
  const insertedProfiles: Array<Record<string, unknown>> = [];
  const insertedNumberMembers: Array<Record<string, unknown>> = [];
  const updatedUsers: Array<Record<string, unknown>> = [];
  const updatedSessions: Array<Record<string, unknown>> = [];

  const select = () => ({
    from: (table: unknown) => {
      const name = tableName(table);
      return {
        orderBy: async () =>
          name === "accounts" ? (options?.accounts ?? []) : [],
        where: () => ({
          limit: async () => {
            if (name === "users") {
              return options?.existingUser ? [options.existingUser] : [];
            }
            if (name === "accounts") {
              return options && "targetAccount" in options
                ? options.targetAccount
                  ? [options.targetAccount]
                  : []
                : [{ id: VALID_ACCOUNT_ID, name: "Org Account" }];
            }
            if (name === "whatsapp_config") {
              return options?.whatsappConfigs ?? [];
            }
            return [];
          },
        }),
      };
    },
  });

  const insert = (table: unknown) => {
    const name = tableName(table);
    return {
      values: (
        values: Record<string, unknown> | Array<Record<string, unknown>>,
      ) => {
        const list = Array.isArray(values) ? values : [values];
        if (name === "users") insertedUsers.push(...list);
        else if (name === "accounts") insertedAccounts.push(...list);
        else if (name === "profiles") insertedProfiles.push(...list);
        else if (name === "whatsapp_number_members")
          insertedNumberMembers.push(...list);

        const first = list[0] ?? {};
        const result = {
          onConflictDoNothing: async () => [],
          returning: async () => {
            if (name === "users") return [{ id: CREATED_USER_ID }];
            if (name === "accounts") {
              return [
                {
                  id: PERSONAL_ACCOUNT_ID,
                  name: String(first.name ?? "Org"),
                },
              ];
            }
            return [];
          },
        };
        return Object.assign(Promise.resolve([]), result);
      },
    };
  };

  const update = (table: unknown) => {
    const name = tableName(table);
    return {
      set: (values: Record<string, unknown>) => ({
        where: () => {
          if (name === "users") updatedUsers.push(values);
          else if (name === "sessions") updatedSessions.push(values);

          const result = {
            returning: async () =>
              name === "sessions" ? (options?.revokedSessions ?? []) : [],
          };
          return Object.assign(Promise.resolve([]), result);
        },
      }),
    };
  };

  const tx = { select, insert, update };
  const db = {
    select,
    transaction: async <T>(fn: (t: typeof tx) => Promise<T>) => fn(tx),
  };

  return {
    db,
    insertedUsers,
    insertedAccounts,
    insertedProfiles,
    insertedNumberMembers,
    updatedUsers,
    updatedSessions,
  };
}

describe("parseRegisterArgs", () => {
  it("parses long and short flags and strips a leading -- separator", () => {
    const parsed = parseRegisterArgs([
      "--",
      "-n",
      "Jane Doe",
      "--email",
      "jane@org.com",
      "-p",
      "secret123",
      "-a",
      VALID_ACCOUNT_ID,
      "--role",
      "admin",
    ]);

    expect(parsed).toEqual({
      fullName: "Jane Doe",
      email: "jane@org.com",
      password: "secret123",
      accountId: VALID_ACCOUNT_ID,
      accountName: undefined,
      role: "admin",
      listAccounts: false,
      resetPassword: false,
      help: false,
    });
  });

  it("parses --list-accounts, --reset-password, and --help flags", () => {
    expect(parseRegisterArgs(["--list-accounts"]).listAccounts).toBe(true);
    expect(parseRegisterArgs(["--reset-password"]).resetPassword).toBe(true);
    expect(parseRegisterArgs(["-h"]).help).toBe(true);
  });
});

describe("validateRegistrationInput", () => {
  it("normalizes standalone owner registration", () => {
    const result = validateRegistrationInput({
      fullName: "  Jane Doe ",
      email: "  JANE@Org.com ",
      password: "password123",
      accountName: " Acme Corp ",
    });

    expect(result).toEqual({
      fullName: "Jane Doe",
      email: "jane@org.com",
      password: "password123",
      accountId: undefined,
      accountName: "Acme Corp",
      role: "owner",
    });
  });

  it("defaults role to agent when joining an existing account", () => {
    const result = validateRegistrationInput({
      fullName: "Alex Lee",
      email: "alex@org.com",
      password: "password123",
      accountId: VALID_ACCOUNT_ID,
    });

    expect(result.role).toBe("agent");
    expect(result.accountId).toBe(VALID_ACCOUNT_ID);
  });

  it("rejects invalid emails, short passwords, missing names, and bad UUIDs", () => {
    expect(() =>
      validateRegistrationInput({
        fullName: "",
        email: "a@b.com",
        password: "password123",
      }),
    ).toThrow(/Full name/);

    expect(() =>
      validateRegistrationInput({
        fullName: "Jane",
        email: "not-an-email",
        password: "password123",
      }),
    ).toThrow(/valid email/);

    expect(() =>
      validateRegistrationInput({
        fullName: "Jane",
        email: "jane@org.com",
        password: "123",
      }),
    ).toThrow(/at least 6 characters/);

    expect(() =>
      validateRegistrationInput({
        fullName: "Jane",
        email: "jane@org.com",
        password: "password123",
        accountId: "not-a-uuid",
      }),
    ).toThrow(/Invalid account UUID/);
  });

  it("rejects incompatible account/role/account-name combinations", () => {
    expect(() =>
      validateRegistrationInput({
        fullName: "Jane",
        email: "jane@org.com",
        password: "password123",
        accountId: VALID_ACCOUNT_ID,
        role: "owner",
      }),
    ).toThrow(/Cannot assign "owner"/);

    expect(() =>
      validateRegistrationInput({
        fullName: "Jane",
        email: "jane@org.com",
        password: "password123",
        role: "agent",
      }),
    ).toThrow(/--role can only be used with --account/);

    expect(() =>
      validateRegistrationInput({
        fullName: "Jane",
        email: "jane@org.com",
        password: "password123",
        accountId: VALID_ACCOUNT_ID,
        accountName: "Acme",
      }),
    ).toThrow(/--account-name can only be used when creating/);
  });
});

describe("validateResetPasswordInput", () => {
  it("normalizes email and validates password length", () => {
    expect(
      validateResetPasswordInput({
        email: "  JANE@Org.com ",
        password: "newpassword",
      }),
    ).toEqual({ email: "jane@org.com", password: "newpassword" });

    expect(() =>
      validateResetPasswordInput({ email: "bad", password: "newpassword" }),
    ).toThrow(/valid email/);
    expect(() =>
      validateResetPasswordInput({ email: "a@b.com", password: "123" }),
    ).toThrow(/at least 6 characters/);
  });
});

describe("registerUser", () => {
  it("creates a verified standalone owner with a new organization account", async () => {
    const fake = createFakeDrizzleDb();

    const res = await registerUser(fake.db, {
      fullName: "Jane Doe",
      email: "jane@org.com",
      password: "password123",
      accountName: "Acme Org",
    });

    expect(fake.insertedUsers).toHaveLength(1);
    expect(fake.insertedUsers[0].email).toBe("jane@org.com");
    expect(String(fake.insertedUsers[0].passwordHash)).toMatch(
      /^scrypt\$16384\$8\$1\$[0-9a-f]+\$[0-9a-f]+$/,
    );
    expect(fake.insertedAccounts).toEqual([
      { name: "Acme Org", ownerUserId: CREATED_USER_ID },
    ]);
    expect(fake.insertedProfiles).toEqual([
      {
        userId: CREATED_USER_ID,
        fullName: "Jane Doe",
        email: "jane@org.com",
        accountId: PERSONAL_ACCOUNT_ID,
        accountRole: "owner",
      },
    ]);
    expect(res).toEqual({
      userId: CREATED_USER_ID,
      email: "jane@org.com",
      fullName: "Jane Doe",
      accountId: PERSONAL_ACCOUNT_ID,
      accountName: "Acme Org",
      role: "owner",
    });
  });

  it("assigns a user directly to an existing account without creating a personal account", async () => {
    const fake = createFakeDrizzleDb({
      targetAccount: { id: VALID_ACCOUNT_ID, name: "Acme Org" },
      whatsappConfigs: [{ id: "num-1" }, { id: "num-2" }],
    });

    const res = await registerUser(fake.db, {
      fullName: "Alex Lee",
      email: "alex@org.com",
      password: "password123",
      accountId: VALID_ACCOUNT_ID,
      role: "admin",
    });

    expect(fake.insertedAccounts).toEqual([]);
    expect(fake.insertedNumberMembers).toEqual([]);
    expect(fake.insertedProfiles).toEqual([
      {
        userId: CREATED_USER_ID,
        fullName: "Alex Lee",
        email: "alex@org.com",
        accountId: VALID_ACCOUNT_ID,
        accountRole: "admin",
      },
    ]);
    expect(res).toEqual({
      userId: CREATED_USER_ID,
      email: "alex@org.com",
      fullName: "Alex Lee",
      accountId: VALID_ACCOUNT_ID,
      accountName: "Acme Org",
      role: "admin",
    });
  });

  it("grants per-number access rows across all account numbers when joining as agent or viewer", async () => {
    const fake = createFakeDrizzleDb({
      targetAccount: { id: VALID_ACCOUNT_ID, name: "Acme Org" },
      whatsappConfigs: [{ id: "num-1" }, { id: "num-2" }],
    });

    const res = await registerUser(fake.db, {
      fullName: "Sam Agent",
      email: "sam@org.com",
      password: "password123",
      accountId: VALID_ACCOUNT_ID,
      role: "viewer",
    });

    expect(fake.insertedNumberMembers).toEqual([
      {
        accountId: VALID_ACCOUNT_ID,
        whatsappConfigId: "num-1",
        userId: CREATED_USER_ID,
        role: "viewer",
      },
      {
        accountId: VALID_ACCOUNT_ID,
        whatsappConfigId: "num-2",
        userId: CREATED_USER_ID,
        role: "viewer",
      },
    ]);
    expect(res.role).toBe("viewer");
  });

  it("aborts before inserting a user if the email already exists", async () => {
    const fake = createFakeDrizzleDb({
      existingUser: { id: "existing-1" },
    });

    await expect(
      registerUser(fake.db, {
        fullName: "Jane Doe",
        email: "jane@org.com",
        password: "password123",
      }),
    ).rejects.toThrow(/already exists/);

    expect(fake.insertedUsers).toEqual([]);
  });

  it("aborts before inserting a user if the target account does not exist", async () => {
    const fake = createFakeDrizzleDb({ targetAccount: null });

    await expect(
      registerUser(fake.db, {
        fullName: "Alex Lee",
        email: "alex@org.com",
        password: "password123",
        accountId: VALID_ACCOUNT_ID,
      }),
    ).rejects.toThrow(`Account not found: ${VALID_ACCOUNT_ID}`);

    expect(fake.insertedUsers).toEqual([]);
  });

  it("lists accounts ordered from Drizzle", async () => {
    const fake = createFakeDrizzleDb({
      accounts: [
        {
          id: VALID_ACCOUNT_ID,
          name: "Acme Org",
          ownerUserId: CREATED_USER_ID,
          createdAt: new Date("2026-01-01T00:00:00Z"),
        },
      ],
    });

    const accounts = await listAccounts(fake.db);
    expect(accounts).toEqual([
      {
        id: VALID_ACCOUNT_ID,
        name: "Acme Org",
        owner_user_id: CREATED_USER_ID,
        created_at: "2026-01-01T00:00:00.000Z",
      },
    ]);
  });
});

describe("resetUserPassword", () => {
  it("updates the password hash and revokes active sessions", async () => {
    const fake = createFakeDrizzleDb({
      existingUser: { id: CREATED_USER_ID, email: "jane@org.com" },
      revokedSessions: [{ id: "sess-1" }, { id: "sess-2" }],
    });

    const res = await resetUserPassword(fake.db, {
      email: "JANE@org.com",
      password: "newsecretpass",
    });

    expect(fake.updatedUsers).toHaveLength(1);
    expect(String(fake.updatedUsers[0].passwordHash)).toMatch(
      /^scrypt\$16384\$8\$1\$[0-9a-f]+\$[0-9a-f]+$/,
    );
    expect(fake.updatedSessions).toHaveLength(1);
    expect(fake.updatedSessions[0].revokedAt).toBeInstanceOf(Date);
    expect(res).toEqual({
      userId: CREATED_USER_ID,
      email: "jane@org.com",
      revokedSessions: 2,
    });
  });

  it("throws when the user email does not exist", async () => {
    const fake = createFakeDrizzleDb({ existingUser: null });
    await expect(
      resetUserPassword(fake.db, {
        email: "missing@org.com",
        password: "newsecretpass",
      }),
    ).rejects.toThrow("User not found: missing@org.com");
  });
});
