import { existsSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";

export const ASSIGNABLE_ROLES = ["admin", "agent", "viewer"];
export const MIN_PASSWORD_LENGTH = 6;
export const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export const USAGE_TEXT = `Usage: pnpm register-user [options]

Provision a pre-confirmed user in Supabase Auth and assign them to an
organization account. Prompts interactively for any missing fields when
run in a terminal.

Options:
  -e, --email <email>         User email address (required non-interactively)
  -p, --password <password>   Initial password, min 6 chars (required non-interactively)
  -n, --name <full name>      User full name (required non-interactively)
  -a, --account <uuid>        Existing organization account UUID to join
      --account-name <name>   Organization name (only when creating a new account)
  -r, --role <role>           Role when joining --account: admin | agent | viewer
                              (default: agent; "owner" is not allowed)
      --list-accounts         List existing organization accounts and exit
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
    help: Boolean(values.help),
  };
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

export async function listAccounts(adminClient) {
  const { data, error } = await adminClient
    .from("accounts")
    .select("id, name, owner_user_id, created_at")
    .order("created_at", { ascending: true });

  if (error) {
    throw new Error(`Failed to list accounts: ${error.message}`);
  }
  return data ?? [];
}

/**
 * Provisions a pre-confirmed Supabase Auth user and either creates a new
 * organization account (owner) or attaches them to an existing account.
 */
export async function registerUser(adminClient, rawInput, options = {}) {
  const warn = options.warn ?? ((message) => console.warn(message));
  const input = validateRegistrationInput(rawInput);

  let targetAccount = null;
  if (input.accountId) {
    const { data, error } = await adminClient
      .from("accounts")
      .select("id, name")
      .eq("id", input.accountId)
      .maybeSingle();

    if (error) {
      throw new Error(`Failed to verify target account: ${error.message}`);
    }
    if (!data) {
      throw new Error(`Account not found: ${input.accountId}`);
    }
    targetAccount = data;
  }

  const { data: created, error: createError } =
    await adminClient.auth.admin.createUser({
      email: input.email,
      password: input.password,
      email_confirm: true,
      user_metadata: {
        full_name: input.fullName,
      },
    });

  if (createError || !created?.user) {
    throw new Error(
      `Failed to create user: ${createError?.message ?? "Unknown error"}`,
    );
  }

  const user = created.user;

  const { data: profile, error: profileReadError } = await adminClient
    .from("profiles")
    .select("account_id, account_role")
    .eq("user_id", user.id)
    .maybeSingle();

  const personalAccountId = profile?.account_id ?? null;

  const rollback = async (reason) => {
    const rollbackNotes = [];
    // accounts.owner_user_id references auth.users(id) ON DELETE RESTRICT,
    // so the temporary personal account must be deleted before deleteUser().
    if (personalAccountId && personalAccountId !== input.accountId) {
      const { error: accDelErr } = await adminClient
        .from("accounts")
        .delete()
        .eq("id", personalAccountId)
        .eq("owner_user_id", user.id);
      if (accDelErr) {
        rollbackNotes.push(
          `temp account cleanup failed: ${accDelErr.message}`,
        );
      }
    }
    const { error: userDelErr } = await adminClient.auth.admin.deleteUser(
      user.id,
    );
    if (userDelErr) {
      rollbackNotes.push(`auth user delete failed: ${userDelErr.message}`);
    }
    const suffix =
      rollbackNotes.length > 0
        ? ` (rollback warnings: ${rollbackNotes.join("; ")})`
        : "";
    throw new Error(`${reason}${suffix}`);
  };

  if (profileReadError || !profile || !personalAccountId) {
    const detail = profileReadError
      ? profileReadError.message
      : "handle_new_user() did not create a profile/account row.";
    await rollback(`Failed to read provisioned profile: ${detail}`);
  }

  if (input.accountId && targetAccount) {
    const { error: updateProfileError } = await adminClient
      .from("profiles")
      .update({
        account_id: input.accountId,
        account_role: input.role,
      })
      .eq("user_id", user.id);

    if (updateProfileError) {
      await rollback(
        `Failed to assign user to account ${input.accountId}: ${updateProfileError.message}`,
      );
    }

    if (personalAccountId !== input.accountId) {
      const { error: cleanupError } = await adminClient
        .from("accounts")
        .delete()
        .eq("id", personalAccountId)
        .eq("owner_user_id", user.id);

      if (cleanupError) {
        warn(
          `Warning: user moved to ${input.accountId}, but temporary account ${personalAccountId} could not be deleted: ${cleanupError.message}`,
        );
      }
    }

    return {
      userId: user.id,
      email: input.email,
      fullName: input.fullName,
      accountId: targetAccount.id,
      accountName: targetAccount.name,
      role: input.role,
    };
  }

  let finalAccountName = input.fullName || input.email;
  if (input.accountName) {
    const { error: renameError } = await adminClient
      .from("accounts")
      .update({ name: input.accountName })
      .eq("id", personalAccountId);

    if (renameError) {
      await rollback(
        `Failed to set organization account name: ${renameError.message}`,
      );
    }
    finalAccountName = input.accountName;
  }

  return {
    userId: user.id,
    email: input.email,
    fullName: input.fullName,
    accountId: personalAccountId,
    accountName: finalAccountName,
    role: "owner",
  };
}
