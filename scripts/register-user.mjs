#!/usr/bin/env node

import console from "node:console";
import process, { stdin as input, stdout as output } from "node:process";
import { createInterface } from "node:readline/promises";

import {
  ASSIGNABLE_ROLES,
  MIN_PASSWORD_LENGTH,
  USAGE_TEXT,
  createNeonDb,
  listAccounts,
  loadEnvFiles,
  parseRegisterArgs,
  registerUser,
  resetUserPassword,
} from "./register-user-core.mjs";

/**
 * Prompts for a secret on a TTY without echoing characters to stdout.
 */
async function promptHidden(promptText) {
  output.write(promptText);
  return new Promise((resolve, reject) => {
    const wasRaw = input.isRaw;
    input.setRawMode(true);
    input.resume();
    input.setEncoding("utf8");

    let value = "";
    const cleanup = () => {
      input.removeListener("data", onData);
      if (input.isTTY) {
        input.setRawMode(Boolean(wasRaw));
      }
      input.pause();
    };

    const onData = (chunk) => {
      for (const ch of chunk) {
        if (ch === "\u0003") {
          cleanup();
          output.write("\n");
          reject(new Error("Cancelled by user."));
          return;
        }
        if (ch === "\r" || ch === "\n") {
          cleanup();
          output.write("\n");
          resolve(value);
          return;
        }
        if (ch === "\u007f" || ch === "\b") {
          value = value.slice(0, -1);
          continue;
        }
        value += ch;
      }
    };

    input.on("data", onData);
  });
}

async function promptPasswordWithConfirmation(label = "Password") {
  while (true) {
    const first = await promptHidden(
      `${label} (min ${MIN_PASSWORD_LENGTH} chars): `,
    );
    if (first.length < MIN_PASSWORD_LENGTH) {
      console.error(
        `Password must be at least ${MIN_PASSWORD_LENGTH} characters.`,
      );
      continue;
    }
    const confirm = await promptHidden("Confirm password: ");
    if (first !== confirm) {
      console.error("Passwords do not match. Try again.");
      continue;
    }
    return first;
  }
}

async function collectResetInput(args) {
  const rl = createInterface({ input, output });
  try {
    let email = args.email?.trim();
    while (!email) {
      email = (await rl.question("Email: ")).trim();
      if (!email) console.error("Email cannot be empty.");
    }

    let password = args.password;
    rl.pause();
    if (!password) {
      password = await promptPasswordWithConfirmation("New password");
    }

    return { email, password };
  } finally {
    rl.close();
  }
}

async function collectInteractiveInput(args, db) {
  const rl = createInterface({ input, output });
  try {
    let fullName = args.fullName?.trim();
    while (!fullName) {
      fullName = (await rl.question("Full name: ")).trim();
      if (!fullName) console.error("Full name cannot be empty.");
    }

    let email = args.email?.trim();
    while (!email) {
      email = (await rl.question("Email: ")).trim();
      if (!email) console.error("Email cannot be empty.");
    }

    let password = args.password;
    rl.pause();
    if (!password) {
      password = await promptPasswordWithConfirmation("Password");
    }

    let accountId = args.accountId;
    let accountName = args.accountName;
    let role = args.role;

    if (!accountId && !accountName) {
      const accounts = await listAccounts(db);
      if (accounts.length > 0) {
        console.log("\nTarget organization account:");
        console.log("  0) Create a new organization account (owner)");
        accounts.forEach((acc, index) => {
          console.log(`  ${index + 1}) ${acc.name} (${acc.id})`);
        });

        while (true) {
          const choiceRaw = (
            await rl.question(`Select account [0-${accounts.length}] (default 0): `)
          ).trim();
          if (!choiceRaw || choiceRaw === "0") {
            break;
          }
          const idx = Number.parseInt(choiceRaw, 10);
          if (Number.isInteger(idx) && idx >= 1 && idx <= accounts.length) {
            accountId = accounts[idx - 1].id;
            break;
          }
          console.error(`Please enter a number between 0 and ${accounts.length}.`);
        }
      }
    }

    if (accountId) {
      if (!role) {
        while (true) {
          const roleInput = (
            await rl.question(
              `Role (${ASSIGNABLE_ROLES.join("/")}) [agent]: `,
            )
          )
            .trim()
            .toLowerCase();
          const candidate = roleInput || "agent";
          if (ASSIGNABLE_ROLES.includes(candidate)) {
            role = candidate;
            break;
          }
          console.error(
            `Invalid role "${candidate}". Choose one of: ${ASSIGNABLE_ROLES.join(", ")}.`,
          );
        }
      }
    } else if (!accountName && !role) {
      const orgInput = (
        await rl.question(
          `Organization name (optional, Enter for "${fullName}"): `,
        )
      ).trim();
      if (orgInput) {
        accountName = orgInput;
      }
    }

    return {
      email,
      password,
      fullName,
      accountId,
      accountName,
      role,
    };
  } finally {
    rl.close();
  }
}

async function main() {
  loadEnvFiles();

  let args;
  try {
    args = parseRegisterArgs(process.argv.slice(2));
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    console.error("");
    console.error(USAGE_TEXT);
    process.exit(1);
  }

  if (args.help) {
    console.log(USAGE_TEXT);
    process.exit(0);
  }

  const databaseUrl = process.env.DATABASE_URL?.trim();
  if (!databaseUrl) {
    console.error(
      "Missing DATABASE_URL. Set it in .env.local or your shell environment.",
    );
    process.exit(1);
  }

  const { db, pool } = createNeonDb(databaseUrl);

  try {
    if (args.listAccounts) {
      const accounts = await listAccounts(db);
      if (accounts.length === 0) {
        console.log("No organization accounts found.");
      } else {
        console.log("Organization accounts:");
        for (const acc of accounts) {
          console.log(`  - ${acc.id}  ${acc.name}`);
        }
      }
      return;
    }

    const isInteractive = Boolean(input.isTTY && output.isTTY);

    if (args.resetPassword) {
      const resetInput = isInteractive
        ? await collectResetInput(args)
        : { email: args.email, password: args.password };

      if (!isInteractive && (!resetInput.email || !resetInput.password)) {
        console.error(
          "Missing required flags in non-interactive mode: --email and --password are required with --reset-password.",
        );
        console.error("");
        console.error(USAGE_TEXT);
        process.exit(1);
      }

      const res = await resetUserPassword(db, resetInput);
      console.log("\nPassword updated successfully:");
      console.log(`  User ID:          ${res.userId}`);
      console.log(`  Email:            ${res.email}`);
      console.log(`  Revoked sessions: ${res.revokedSessions}`);
      return;
    }

    const registrationInput = isInteractive
      ? await collectInteractiveInput(args, db)
      : args;

    if (
      !isInteractive &&
      (!registrationInput.email ||
        !registrationInput.password ||
        !registrationInput.fullName)
    ) {
      console.error(
        "Missing required flags in non-interactive mode: --name, --email, and --password are required.",
      );
      console.error("");
      console.error(USAGE_TEXT);
      process.exit(1);
    }

    const result = await registerUser(db, registrationInput);

    console.log("\nUser registered successfully (email pre-confirmed):");
    console.log(`  User ID:      ${result.userId}`);
    console.log(`  Name:         ${result.fullName}`);
    console.log(`  Email:        ${result.email}`);
    console.log(`  Role:         ${result.role}`);
    console.log(`  Account:      ${result.accountName} (${result.accountId})`);
    console.log("  Sign in at:   /login");
  } finally {
    await pool.end();
  }
}

main().catch((err) => {
  console.error(`\nError: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
