import { desc, sql } from "drizzle-orm";
import {
  type AnyPgColumn,
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";
import { accounts } from "./accounts";
import { users } from "./auth";
import { contacts } from "./crm";

export const automations = pgTable(
  "automations",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    accountId: uuid("account_id")
      .notNull()
      .references(() => accounts.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    description: text("description"),
    triggerType: text("trigger_type").notNull(),
    triggerConfig: jsonb("trigger_config")
      .notNull()
      .default(sql`'{}'::jsonb`),
    isActive: boolean("is_active").notNull().default(false),
    appliesToAllNumbers: boolean("applies_to_all_numbers")
      .notNull()
      .default(true),
    whatsappConfigIds: uuid("whatsapp_config_ids")
      .array()
      .notNull()
      .default(sql`'{}'::uuid[]`),
    executionCount: integer("execution_count").notNull().default(0),
    lastExecutedAt: timestamp("last_executed_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    check(
      "automations_runs_on_check",
      sql`${table.appliesToAllNumbers} OR cardinality(${table.whatsappConfigIds}) > 0 OR ${table.isActive} = FALSE`,
    ),
    index("idx_automations_user_id").on(table.userId),
    index("idx_automations_active_trigger")
      .on(table.triggerType)
      .where(sql`${table.isActive} = TRUE`),
    index("idx_automations_account").on(table.accountId),
    index("idx_automations_account_active_trigger")
      .on(table.accountId, table.triggerType)
      .where(sql`${table.isActive} = TRUE`),
  ],
);

export const automationSteps = pgTable(
  "automation_steps",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    automationId: uuid("automation_id")
      .notNull()
      .references(() => automations.id, { onDelete: "cascade" }),
    parentStepId: uuid("parent_step_id").references(
      (): AnyPgColumn => automationSteps.id,
      { onDelete: "cascade" },
    ),
    branch: text("branch"),
    stepType: text("step_type").notNull(),
    stepConfig: jsonb("step_config")
      .notNull()
      .default(sql`'{}'::jsonb`),
    position: integer("position").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    check(
      "automation_steps_branch_check",
      sql`${table.branch} IS NULL OR ${table.branch} IN ('yes', 'no')`,
    ),
    index("idx_automation_steps_automation_id").on(
      table.automationId,
      table.position,
    ),
    index("idx_automation_steps_parent")
      .on(table.parentStepId)
      .where(sql`${table.parentStepId} IS NOT NULL`),
  ],
);

export const automationLogs = pgTable(
  "automation_logs",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    automationId: uuid("automation_id")
      .notNull()
      .references(() => automations.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    accountId: uuid("account_id")
      .notNull()
      .references(() => accounts.id, { onDelete: "cascade" }),
    contactId: uuid("contact_id").references(() => contacts.id, {
      onDelete: "set null",
    }),
    triggerEvent: text("trigger_event").notNull(),
    stepsExecuted: jsonb("steps_executed")
      .notNull()
      .default(sql`'[]'::jsonb`),
    status: text("status").notNull(),
    errorMessage: text("error_message"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    check(
      "automation_logs_status_check",
      sql`${table.status} IN ('success', 'partial', 'failed')`,
    ),
    index("idx_automation_logs_automation").on(
      table.automationId,
      desc(table.createdAt),
    ),
    index("idx_automation_logs_user").on(table.userId),
    index("idx_automation_logs_account").on(table.accountId),
  ],
);

export const automationPendingExecutions = pgTable(
  "automation_pending_executions",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    automationId: uuid("automation_id")
      .notNull()
      .references(() => automations.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    accountId: uuid("account_id")
      .notNull()
      .references(() => accounts.id, { onDelete: "cascade" }),
    contactId: uuid("contact_id").references(() => contacts.id, {
      onDelete: "set null",
    }),
    logId: uuid("log_id").references(() => automationLogs.id, {
      onDelete: "cascade",
    }),
    parentStepId: uuid("parent_step_id").references(() => automationSteps.id, {
      onDelete: "set null",
    }),
    parkedStepId: uuid("parked_step_id"),
    branch: text("branch"),
    nextStepPosition: integer("next_step_position").notNull(),
    context: jsonb("context")
      .notNull()
      .default(sql`'{}'::jsonb`),
    status: text("status").notNull().default("pending"),
    runAt: timestamp("run_at", { withTimezone: true }).notNull(),
    claimedAt: timestamp("claimed_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    check(
      "automation_pending_executions_branch_check",
      sql`${table.branch} IS NULL OR ${table.branch} IN ('yes', 'no')`,
    ),
    check(
      "automation_pending_executions_status_check",
      sql`${table.status} IN ('pending', 'running', 'done', 'failed', 'awaiting_reply', 'expired', 'superseded')`,
    ),
    index("idx_automation_pending_due")
      .on(table.runAt)
      .where(sql`${table.status} = 'pending'`),
    index("idx_automation_pending_account").on(table.accountId),
    index("idx_automation_pending_awaiting_reply")
      .on(table.accountId, table.contactId)
      .where(sql`${table.status} = 'awaiting_reply'`),
    index("idx_automation_pending_stalled")
      .on(table.claimedAt)
      .where(sql`${table.status} = 'running'`),
  ],
);
