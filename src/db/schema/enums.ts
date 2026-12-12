import { pgEnum } from "drizzle-orm/pg-core";

export const accountRoleEnum = pgEnum("account_role_enum", [
  "owner",
  "admin",
  "agent",
  "viewer",
]);

export type AccountRoleDb = (typeof accountRoleEnum.enumValues)[number];

export const numberRoleEnum = pgEnum("number_role_enum", [
  "manager",
  "agent",
  "viewer",
]);

export type NumberRoleDb = (typeof numberRoleEnum.enumValues)[number];
