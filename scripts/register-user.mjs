#!/usr/bin/env node

import { stdin as input, stdout as output } from "node:process";
import { createInterface } from "node:readline/promises";
import { createClient } from "@supabase/supabase-js";

import {
  ASSIGNABLE_ROLES,
  MIN_PASSWORD_LENGTH,
  USAGE_TEXT,
  listAccounts,
  loadEnvFiles,
  parseRegisterArgs,
  registerUser,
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

async function collectInteractiveInput(args, adminClient) {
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
    while (!password) {
      const first = await promptHidden(
        `Password (min ${MIN_PASSWORD_LENGTH} chars): `,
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
      password = first;
    }

    let accountId = args.accountId;
    let accountName = args.accountName;
    let role = args.role;

    if (!accountId && !accountName) {
      const accounts = await listAccounts(adminClient);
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

  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim();
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim();

  if (!supabaseUrl || !serviceRoleKey) {
    console.error(
      "Missing NEXT_PUBLIC_SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY. Set them in .env.local or your shell environment.",
    );
    process.exit(1);
  }

  const adminClient = createClient(supabaseUrl, serviceRoleKey, {
    auth: {
      autoRefreshToken: false,
      persistSession: false,
    },
  });

  if (args.listAccounts) {
    const accounts = await listAccounts(adminClient);
    if (accounts.length === 0) {
      console.log("No organization accounts found.");
    } else {
      console.log("Organization accounts:");
      for (const acc of accounts) {
        console.log(`  - ${acc.id}  ${acc.name}`);
      }
    }
    process.exit(0);
  }

  const isInteractive = Boolean(input.isTTY && output.isTTY);
  const registrationInput = isInteractive
    ? await collectInteractiveInput(args, adminClient)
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

  const result = await registerUser(adminClient, registrationInput);

  console.log("\nUser registered successfully (email pre-confirmed):");
  console.log(`  User ID:      ${result.userId}`);
  console.log(`  Name:         ${result.fullName}`);
  console.log(`  Email:        ${result.email}`);
  console.log(`  Role:         ${result.role}`);
  console.log(`  Account:      ${result.accountName} (${result.accountId})`);
  console.log("  Sign in at:   /login");
}

main().catch((err) => {
  console.error(`\nError: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
