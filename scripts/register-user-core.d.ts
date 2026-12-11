import type { Pool } from "@neondatabase/serverless";
import type { NeonDatabase } from "drizzle-orm/neon-serverless";

export const ASSIGNABLE_ROLES: readonly ["admin", "agent", "viewer"];
export const MIN_PASSWORD_LENGTH: number;
export const UUID_RE: RegExp;
export const USAGE_TEXT: string;

export interface ParsedRegisterArgs {
  email: string | undefined;
  password: string | undefined;
  fullName: string | undefined;
  accountId: string | undefined;
  accountName: string | undefined;
  role: string | undefined;
  listAccounts: boolean;
  resetPassword: boolean;
  help: boolean;
}

export interface RegistrationInput {
  email?: string;
  password?: string;
  fullName?: string;
  accountId?: string;
  accountName?: string;
  role?: string;
}

export interface ValidatedRegistrationInput {
  email: string;
  password: string;
  fullName: string;
  accountId: string | undefined;
  accountName: string | undefined;
  role: "owner" | "admin" | "agent" | "viewer";
}

export interface ResetPasswordInput {
  email?: string;
  password?: string;
}

export interface ValidatedResetPasswordInput {
  email: string;
  password: string;
}

export interface AccountSummary {
  id: string;
  name: string;
  owner_user_id: string;
  created_at: string;
}

export interface RegisteredUserResult {
  userId: string;
  email: string;
  fullName: string;
  accountId: string;
  accountName: string;
  role: "owner" | "admin" | "agent" | "viewer";
}

export interface ResetPasswordResult {
  userId: string;
  email: string;
  revokedSessions: number;
}

export function loadEnvFiles(cwd?: string): void;
export function parseRegisterArgs(argv: string[]): ParsedRegisterArgs;
export function hashPassword(password: string): Promise<string>;
export function validateRegistrationInput(
  input: RegistrationInput,
): ValidatedRegistrationInput;
export function validateResetPasswordInput(
  input: ResetPasswordInput,
): ValidatedResetPasswordInput;
export function createNeonDb(databaseUrl: string): {
  db: NeonDatabase;
  pool: Pool;
};
export function listAccounts(db: NeonDatabase): Promise<AccountSummary[]>;
export function registerUser(
  db: NeonDatabase,
  rawInput: RegistrationInput,
): Promise<RegisteredUserResult>;
export function resetUserPassword(
  db: NeonDatabase,
  rawInput: ResetPasswordInput,
): Promise<ResetPasswordResult>;
