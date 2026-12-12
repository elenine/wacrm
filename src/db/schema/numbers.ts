import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";
import { accounts } from "./accounts";
import { users } from "./auth";
import { numberRoleEnum } from "./enums";
import { flows } from "./flows";
import { whatsappConfig } from "./whatsapp";

/** Per-number access grants for non-admin members (manager | agent | viewer). */
export const whatsappNumberMembers = pgTable(
  "whatsapp_number_members",
  {
    accountId: uuid("account_id")
      .notNull()
      .references(() => accounts.id, { onDelete: "cascade" }),
    whatsappConfigId: uuid("whatsapp_config_id")
      .notNull()
      .references(() => whatsappConfig.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    role: numberRoleEnum("role").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.whatsappConfigId, table.userId] }),
    index("idx_wnm_account_user").on(table.accountId, table.userId),
  ],
);

/** Per-number configuration: look, hours, routing, welcome. */
export const whatsappNumberSettings = pgTable(
  "whatsapp_number_settings",
  {
    whatsappConfigId: uuid("whatsapp_config_id")
      .primaryKey()
      .references(() => whatsappConfig.id, { onDelete: "cascade" }),
    accountId: uuid("account_id")
      .notNull()
      .references(() => accounts.id, { onDelete: "cascade" }),
    color: text("color").notNull().default("violet"),
    avatarUrl: text("avatar_url"),
    timezone: text("timezone").notNull().default("UTC"),
    businessHoursEnabled: boolean("business_hours_enabled")
      .notNull()
      .default(false),
    businessHours: jsonb("business_hours"),
    closedDates: jsonb("closed_dates")
      .notNull()
      .default(sql`'[]'::jsonb`),
    awayMessageEnabled: boolean("away_message_enabled")
      .notNull()
      .default(false),
    awayMessageText: text("away_message_text"),
    autoAssignMode: text("auto_assign_mode").notNull().default("off"),
    autoAssignEligibleUserIds: uuid("auto_assign_eligible_user_ids")
      .array()
      .notNull()
      .default(sql`'{}'::uuid[]`),
    autoAssignCursor: uuid("auto_assign_cursor"),
    replyTargetMinutes: integer("reply_target_minutes"),
    welcomeMode: text("welcome_mode").notNull().default("none"),
    welcomeMessageText: text("welcome_message_text"),
    welcomeFlowId: uuid("welcome_flow_id").references(() => flows.id, {
      onDelete: "set null",
    }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    check(
      "wns_color_check",
      sql`${table.color} IN ('violet','emerald','amber','blue','rose','yellow','cyan','slate')`,
    ),
    check(
      "wns_auto_assign_mode_check",
      sql`${table.autoAssignMode} IN ('off','round_robin','least_busy')`,
    ),
    check(
      "wns_reply_target_check",
      sql`${table.replyTargetMinutes} IS NULL OR ${table.replyTargetMinutes} BETWEEN 1 AND 1440`,
    ),
    check(
      "wns_welcome_mode_check",
      sql`${table.welcomeMode} IN ('none','message','flow')`,
    ),
    index("idx_wns_account").on(table.accountId),
  ],
);
