import { randomBytes, scrypt as scryptCallback } from "node:crypto";
import { existsSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import { parseArgs } from "node:util";
import { Pool } from "@neondatabase/serverless";
import { and, asc, eq, isNull } from "drizzle-orm";
import { drizzle } from "drizzle-orm/neon-serverless";
import {
  pgEnum,
  pgTable,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";

export const ASSIGNABLE_ROLES = ["admin", "agent", "viewer"];
export const MIN_PASSWORD_LENGTH = 6;
export const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const SCRYPT_N = 16384;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const SCRYPT_KEY_LEN = 64;
const SCRYPT_SALT_BYTES = 16;

const accountRoleEnum = pgEnum("account_role_enum", [
  "owner",
  "admin",
  "agent",
  "viewer",
]);

const numberRoleEnum = pgEnum("number_role_enum", [
  "manager",
  "agent",
  "viewer",
]);

const usersTable = pgTable("users", {
  id: uuid("id").defaultRandom().primaryKey(),
  email: text("email").notNull().unique(),
  passwordHash: text("password_hash").notNull(),
  emailVerifiedAt: timestamp("email_verified_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true })
    .defaultNow()
    .notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .defaultNow()
    .notNull(),
});

const sessionsTable = pgTable("sessions", {
  id: uuid("id").defaultRandom().primaryKey(),
  userId: uuid("user_id").notNull(),
  revokedAt: timestamp("revoked_at", { withTimezone: true }),
});

const accountsTable = pgTable("accounts", {
  id: uuid("id").defaultRandom().primaryKey(),
  name: text("name").notNull(),
  ownerUserId: uuid("owner_user_id").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true })
    .defaultNow()
    .notNull(),
});

const profilesTable = pgTable("profiles", {
  id: uuid("id").defaultRandom().primaryKey(),
  userId: uuid("user_id").notNull().unique(),
  fullName: text("full_name").notNull(),
  email: text("email").notNull(),
  accountId: uuid("account_id").notNull(),
  accountRole: accountRoleEnum("account_role").notNull(),
});

const whatsappConfigTable = pgTable("whatsapp_config", {
  id: uuid("id").defaultRandom().primaryKey(),
  accountId: uuid("account_id").notNull(),
});

const whatsappNumberMembersTable = pgTable("whatsapp_number_members", {
  id: uuid("id").defaultRandom().primaryKey(),
  accountId: uuid("account_id").notNull(),
  whatsappConfigId: uuid("whatsapp_config_id").notNull(),
  userId: uuid("user_id").notNull(),
  role: numberRoleEnum("role").notNull(),
});

export const USAGE_TEXT = `Usage: pnpm register-user [options]

Provision a pre-confirmed user in Neon Postgres and assign them to an
organization account, or reset an existing user's password. Prompts
interactively for any missing fields when run in a terminal.

Options:
  -e, --email <email>         User email address (required non-interactively)
  -p, --password <password>   Password, min 6 chars (required non-interactively)
  -n, --name <full name>      User full name (required non-interactively for registration)
  -a, --account <uuid>        Existing organization account UUID to join
      --account-name <name>   Organization name (only when creating a new account)
  -r, --role <role>           Role when joining --account: admin | agent | viewer
                              (default: agent; "owner" is not allowed)
      --list-accounts         List existing organization accounts and exit
      --reset-password        Reset an existing user's password and revoke active sessions
  -h, --help                  Show this help message

Examples:
  # Interactive wizard
  pnpm register-user

  # List existing accounts to find an account UUID
  pnpm register-user --list-accounts

  # Create a new organization owner
  pnpm register-user --name "Jane Doe" --email jane@org.com --password "secretpass" --account-name "Acme Support"

  # Add an agent to an existing organization account
  pnpm register-user --name "Alex Lee" --email alex@org.com --password "secretpass" --account <account-uuid> --role agent

  # Reset an existing user's password
  pnpm register-user --reset-password --email jane@org.com --password "newsecretpass"
`;

/**
 * Loads `.env.local` then `.env` into `process.env` without overwriting
 * variables already present in the environment.
 */
export function loadEnvFiles(cwd = process.cwd()) {
  if (typeof process.loadEnvFile !== "function") return;
  for (const filename of [".env.local", ".env"]) {
    const filePath = join(cwd, filename);
    if (existsSync(filePath)) {
      process.loadEnvFile(filePath);
    }
  }
}

export function parseRegisterArgs(argv) {
  const normalizedArgv = argv[0] === "--" ? argv.slice(1) : argv;
  const { values } = parseArgs({
    args: normalizedArgv,
    strict: true,
    allowPositionals: false,
    options: {
      email: { type: "string", short: "e" },
      password: { type: "string", short: "p" },
      name: { type: "string", short: "n" },
      account: { type: "string", short: "a" },
      "account-name": { type: "string" },
      role: { type: "string", short: "r" },
      "list-accounts": { type: "boolean", default: false },
      "reset-password": { type: "boolean", default: false },
      help: { type: "boolean", short: "h", default: false },
    },
  });

  return {
    email: values.email,
    password: values.password,
    fullName: values.name,
    accountId: values.account,
    accountName: values["account-name"],
    role: values.role,
    listAccounts: Boolean(values["list-accounts"]),
    resetPassword: Boolean(values["reset-password"]),
    help: Boolean(values.help),
  };
}

/**
 * Hash a plaintext password with `node:crypto` `scrypt` in the exact format
 * expected by `src/lib/auth/password.ts`: `scrypt$N$r$p$<saltHex>$<hashHex>`.
 */
export async function hashPassword(password) {
  if (typeof password !== "string" || password.length === 0) {
    throw new Error("Password cannot be empty.");
  }
  const salt = randomBytes(SCRYPT_SALT_BYTES);
  const derived = await new Promise((resolve, reject) => {
    scryptCallback(
      password,
      salt,
      SCRYPT_KEY_LEN,
      {
        N: SCRYPT_N,
        r: SCRYPT_R,
        p: SCRYPT_P,
        maxmem: 32 * 1024 * 1024,
      },
      (err, derivedKey) => {
        if (err) reject(err);
        else resolve(derivedKey);
      },
    );
  });
  return `scrypt$${SCRYPT_N}$${SCRYPT_R}$${SCRYPT_P}$${salt.toString("hex")}$${derived.toString("hex")}`;
}

export function validateRegistrationInput(input) {
  const fullName =
    typeof input.fullName === "string" ? input.fullName.trim() : "";
  if (!fullName) {
    throw new Error("Full name is required (--name).");
  }

  const email =
    typeof input.email === "string" ? input.email.trim().toLowerCase() : "";
  if (!EMAIL_RE.test(email)) {
    throw new Error("A valid email address is required (--email).");
  }

  const password = typeof input.password === "string" ? input.password : "";
  if (password.length < MIN_PASSWORD_LENGTH) {
    throw new Error(
      `Password must be at least ${MIN_PASSWORD_LENGTH} characters.`,
    );
  }

  const accountId =
    typeof input.accountId === "string" && input.accountId.trim()
      ? input.accountId.trim()
      : undefined;
  const accountName =
    typeof input.accountName === "string" && input.accountName.trim()
      ? input.accountName.trim()
      : undefined;
  const rawRole =
    typeof input.role === "string" && input.role.trim()
      ? input.role.trim().toLowerCase()
      : undefined;

  if (accountId) {
    if (!UUID_RE.test(accountId)) {
      throw new Error(`Invalid account UUID: ${accountId}`);
    }
    if (accountName) {
      throw new Error(
        "--account-name can only be used when creating a new organization account.",
      );
    }
    const role = rawRole ?? "agent";
    if (!ASSIGNABLE_ROLES.includes(role)) {
      if (role === "owner") {
        throw new Error(
          'Cannot assign "owner" when joining an existing account. Use Settings -> Members to transfer ownership.',
        );
      }
      throw new Error(
        `Invalid role "${role}". Expected one of: ${ASSIGNABLE_ROLES.join(", ")}.`,
      );
    }
    return {
      email,
      password,
      fullName,
      accountId,
      accountName: undefined,
      role,
    };
  }

  if (rawRole && rawRole !== "owner") {
    throw new Error(
      "--role can only be used with --account <uuid>; new organization accounts are always created as owner.",
    );
  }

  return {
    email,
    password,
    fullName,
    accountId: undefined,
    accountName,
    role: "owner",
  };
}

export function validateResetPasswordInput(input) {
  const email =
    typeof input.email === "string" ? input.email.trim().toLowerCase() : "";
  if (!EMAIL_RE.test(email)) {
    throw new Error("A valid email address is required (--email).");
  }
  const password = typeof input.password === "string" ? input.password : "";
  if (password.length < MIN_PASSWORD_LENGTH) {
    throw new Error(
      `Password must be at least ${MIN_PASSWORD_LENGTH} characters.`,
    );
  }
  return { email, password };
}

export function createNeonDb(databaseUrl) {
  const pool = new Pool({ connectionString: databaseUrl });
  const db = drizzle(pool);
  return { db, pool };
}

export async function listAccounts(db) {
  const rows = await db
    .select({
      id: accountsTable.id,
      name: accountsTable.name,
      ownerUserId: accountsTable.ownerUserId,
      createdAt: accountsTable.createdAt,
    })
    .from(accountsTable)
    .orderBy(asc(accountsTable.createdAt));

  return rows.map((row) => ({
    id: row.id,
    name: row.name,
    owner_user_id: row.ownerUserId,
    created_at:
      row.createdAt instanceof Date
        ? row.createdAt.toISOString()
        : String(row.createdAt),
  }));
}

/**
 * Provisions a pre-confirmed user in Neon Postgres and either creates a new
 * organization account (owner) or attaches them to an existing account.
 */
export async function registerUser(db, rawInput) {
  const input = validateRegistrationInput(rawInput);
  const passwordHash = await hashPassword(input.password);

  return db.transaction(async (tx) => {
    const [existingUser] = await tx
      .select({ id: usersTable.id })
      .from(usersTable)
      .where(eq(usersTable.email, input.email))
      .limit(1);

    if (existingUser) {
      throw new Error(`A user with email ${input.email} already exists.`);
    }

    let targetAccount = null;
    if (input.accountId) {
      const [found] = await tx
        .select({ id: accountsTable.id, name: accountsTable.name })
        .from(accountsTable)
        .where(eq(accountsTable.id, input.accountId))
        .limit(1);

      if (!found) {
        throw new Error(`Account not found: ${input.accountId}`);
      }
      targetAccount = found;
    }

    const [createdUser] = await tx
      .insert(usersTable)
      .values({
        email: input.email,
        passwordHash,
        emailVerifiedAt: new Date(),
      })
      .returning({ id: usersTable.id });

    if (!createdUser) {
      throw new Error("Failed to insert user row.");
    }

    if (targetAccount) {
      await tx.insert(profilesTable).values({
        userId: createdUser.id,
        fullName: input.fullName,
        email: input.email,
        accountId: targetAccount.id,
        accountRole: input.role,
      });

      if (input.role === "agent" || input.role === "viewer") {
        const numberRows = await tx
          .select({ id: whatsappConfigTable.id })
          .from(whatsappConfigTable)
          .where(eq(whatsappConfigTable.accountId, targetAccount.id))
          .limit(500);

        if (numberRows.length > 0) {
          await tx
            .insert(whatsappNumberMembersTable)
            .values(
              numberRows.map((row) => ({
                accountId: targetAccount.id,
                whatsappConfigId: row.id,
                userId: createdUser.id,
                role: input.role,
              })),
            )
            .onConflictDoNothing();
        }
      }

      return {
        userId: createdUser.id,
        email: input.email,
        fullName: input.fullName,
        accountId: targetAccount.id,
        accountName: targetAccount.name,
        role: input.role,
      };
    }

    const finalAccountName = input.accountName || input.fullName || input.email;
    const [createdAccount] = await tx
      .insert(accountsTable)
      .values({
        name: finalAccountName,
        ownerUserId: createdUser.id,
      })
      .returning({ id: accountsTable.id, name: accountsTable.name });

    if (!createdAccount) {
      throw new Error("Failed to create organization account.");
    }

    await tx.insert(profilesTable).values({
      userId: createdUser.id,
      fullName: input.fullName,
      email: input.email,
      accountId: createdAccount.id,
      accountRole: "owner",
    });

    return {
      userId: createdUser.id,
      email: input.email,
      fullName: input.fullName,
      accountId: createdAccount.id,
      accountName: createdAccount.name,
      role: "owner",
    };
  });
}

/**
 * Updates an existing user's `password_hash` and revokes all of their active
 * sessions so stolen or old sessions cannot continue using the account.
 */
export async function resetUserPassword(db, rawInput) {
  const input = validateResetPasswordInput(rawInput);
  const passwordHash = await hashPassword(input.password);

  return db.transaction(async (tx) => {
    const [user] = await tx
      .select({ id: usersTable.id, email: usersTable.email })
      .from(usersTable)
      .where(eq(usersTable.email, input.email))
      .limit(1);

    if (!user) {
      throw new Error(`User not found: ${input.email}`);
    }

    await tx
      .update(usersTable)
      .set({ passwordHash })
      .where(eq(usersTable.id, user.id));

    const revoked = await tx
      .update(sessionsTable)
      .set({ revokedAt: new Date() })
      .where(
        and(
          eq(sessionsTable.userId, user.id),
          isNull(sessionsTable.revokedAt),
        ),
      )
      .returning({ id: sessionsTable.id });

    return {
      userId: user.id,
      email: user.email,
      revokedSessions: revoked.length,
    };
  });
}
