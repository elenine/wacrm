import { describe, expect, it, vi } from "vitest";
import {
  listAccounts,
  parseRegisterArgs,
  registerUser,
  validateRegistrationInput,
} from "../../../scripts/register-user-core.mjs";

const VALID_ACCOUNT_ID = "11111111-1111-4111-8111-111111111111";
const PERSONAL_ACCOUNT_ID = "22222222-2222-4222-8222-222222222222";
const CREATED_USER_ID = "33333333-3333-4333-8333-333333333333";

function createFakeAdminClient(options?: {
  targetAccount?: { id: string; name: string } | null;
  accounts?: Array<{
    id: string;
    name: string;
    owner_user_id: string;
    created_at: string;
  }>;
  profileRow?: { account_id: string; account_role: string } | null;
  profileUpdateError?: { message: string } | null;
  accountRenameError?: { message: string } | null;
  createUserError?: { message: string } | null;
}) {
  const ops: string[] = [];
  const profileUpdates: Array<{ values: Record<string, unknown>; userId: string }> =
    [];
  const accountUpdates: Array<{ values: Record<string, unknown>; id: string }> =
    [];
  const deletedAccounts: Array<{ id?: string; owner_user_id?: string }> = [];

  const createUser = vi.fn(async () => {
    ops.push("auth.createUser");
    if (options?.createUserError) {
      return { data: { user: null }, error: options.createUserError };
    }
    return {
      data: { user: { id: CREATED_USER_ID } },
      error: null,
    };
  });

  const deleteUser = vi.fn(async (userId: string) => {
    ops.push(`auth.deleteUser:${userId}`);
    return { data: { user: null }, error: null };
  });

  const from = vi.fn((table: string) => {
    if (table === "accounts") {
      return {
        select: () => ({
          eq: (_col: string, val: string) => ({
            maybeSingle: async () => {
              ops.push(`accounts.select:${val}`);
              const account =
                options && "targetAccount" in options
                  ? options.targetAccount
                  : { id: VALID_ACCOUNT_ID, name: "Org Account" };
              return { data: account, error: null };
            },
          }),
          order: async () => ({
            data: options?.accounts ?? [],
            error: null,
          }),
        }),
        update: (values: Record<string, unknown>) => ({
          eq: async (_col: string, id: string) => {
            ops.push(`accounts.update:${id}`);
            accountUpdates.push({ values, id });
            return { error: options?.accountRenameError ?? null };
          },
        }),
        delete: () => {
          const filters: Record<string, string> = {};
          const builder = {
            eq: (col: string, val: string) => {
              filters[col] = val;
              if ("id" in filters && "owner_user_id" in filters) {
                ops.push(`accounts.delete:${filters.id}`);
                deletedAccounts.push({ ...filters });
                return Promise.resolve({ error: null });
              }
              return builder;
            },
          };
          return builder;
        },
      };
    }

    if (table === "profiles") {
      return {
        select: () => ({
          eq: (_col: string, userId: string) => ({
            maybeSingle: async () => {
              ops.push(`profiles.select:${userId}`);
              const profile =
                options && "profileRow" in options
                  ? options.profileRow
                  : { account_id: PERSONAL_ACCOUNT_ID, account_role: "owner" };
              return { data: profile, error: null };
            },
          }),
        }),
        update: (values: Record<string, unknown>) => ({
          eq: async (_col: string, userId: string) => {
            ops.push(`profiles.update:${userId}`);
            profileUpdates.push({ values, userId });
            return { error: options?.profileUpdateError ?? null };
          },
        }),
      };
    }

    throw new Error(`Unexpected table: ${table}`);
  });

  return {
    client: {
      auth: { admin: { createUser, deleteUser } },
      from,
    },
    ops,
    createUser,
    deleteUser,
    profileUpdates,
    accountUpdates,
    deletedAccounts,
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
      help: false,
    });
  });

  it("parses --list-accounts and --help flags", () => {
    expect(parseRegisterArgs(["--list-accounts"]).listAccounts).toBe(true);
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

describe("registerUser", () => {
  it("creates a pre-confirmed standalone owner and renames the org account when requested", async () => {
    const fake = createFakeAdminClient();

    const res = await registerUser(fake.client, {
      fullName: "Jane Doe",
      email: "jane@org.com",
      password: "password123",
      accountName: "Acme Org",
    });

    expect(fake.createUser).toHaveBeenCalledWith({
      email: "jane@org.com",
      password: "password123",
      email_confirm: true,
      user_metadata: { full_name: "Jane Doe" },
    });
    expect(fake.accountUpdates).toEqual([
      { id: PERSONAL_ACCOUNT_ID, values: { name: "Acme Org" } },
    ]);
    expect(fake.deletedAccounts).toEqual([]);
    expect(res).toEqual({
      userId: CREATED_USER_ID,
      email: "jane@org.com",
      fullName: "Jane Doe",
      accountId: PERSONAL_ACCOUNT_ID,
      accountName: "Acme Org",
      role: "owner",
    });
  });

  it("assigns a user directly to an existing account and deletes the temporary personal account", async () => {
    const fake = createFakeAdminClient({
      targetAccount: { id: VALID_ACCOUNT_ID, name: "Acme Org" },
    });

    const res = await registerUser(fake.client, {
      fullName: "Alex Lee",
      email: "alex@org.com",
      password: "password123",
      accountId: VALID_ACCOUNT_ID,
      role: "admin",
    });

    expect(fake.profileUpdates).toEqual([
      {
        userId: CREATED_USER_ID,
        values: { account_id: VALID_ACCOUNT_ID, account_role: "admin" },
      },
    ]);
    expect(fake.deletedAccounts).toEqual([
      { id: PERSONAL_ACCOUNT_ID, owner_user_id: CREATED_USER_ID },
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

  it("aborts before creating an auth user if the target account does not exist", async () => {
    const fake = createFakeAdminClient({ targetAccount: null });

    await expect(
      registerUser(fake.client, {
        fullName: "Alex Lee",
        email: "alex@org.com",
        password: "password123",
        accountId: VALID_ACCOUNT_ID,
      }),
    ).rejects.toThrow(`Account not found: ${VALID_ACCOUNT_ID}`);

    expect(fake.createUser).not.toHaveBeenCalled();
  });

  it("deletes the temporary personal account BEFORE deleting the auth user on rollback", async () => {
    const fake = createFakeAdminClient({
      targetAccount: { id: VALID_ACCOUNT_ID, name: "Acme Org" },
      profileUpdateError: { message: "db write failed" },
    });

    await expect(
      registerUser(fake.client, {
        fullName: "Alex Lee",
        email: "alex@org.com",
        password: "password123",
        accountId: VALID_ACCOUNT_ID,
        role: "agent",
      }),
    ).rejects.toThrow(/Failed to assign user to account/);

    const accDeleteIndex = fake.ops.indexOf(
      `accounts.delete:${PERSONAL_ACCOUNT_ID}`,
    );
    const userDeleteIndex = fake.ops.indexOf(
      `auth.deleteUser:${CREATED_USER_ID}`,
    );
    expect(accDeleteIndex).toBeGreaterThan(-1);
    expect(userDeleteIndex).toBeGreaterThan(accDeleteIndex);
  });

  it("lists accounts ordered from the admin client", async () => {
    const fake = createFakeAdminClient({
      accounts: [
        {
          id: VALID_ACCOUNT_ID,
          name: "Acme Org",
          owner_user_id: CREATED_USER_ID,
          created_at: "2026-01-01T00:00:00Z",
        },
      ],
    });

    const accounts = await listAccounts(fake.client);
    expect(accounts).toHaveLength(1);
    expect(accounts[0].name).toBe("Acme Org");
  });
});
