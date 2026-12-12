import { desc, sql } from "drizzle-orm";
import {
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { accounts } from "./accounts";
import { users } from "./auth";
import { contacts, conversations, messages } from "./crm";

export const flows = pgTable(
  "flows",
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
    status: text("status").notNull().default("draft"),
    triggerType: text("trigger_type").notNull(),
    triggerConfig: jsonb("trigger_config")
      .notNull()
      .default(sql`'{}'::jsonb`),
    entryNodeId: text("entry_node_id"),
    appliesToAllNumbers: boolean("applies_to_all_numbers")
      .notNull()
      .default(true),
    whatsappConfigIds: uuid("whatsapp_config_ids")
      .array()
      .notNull()
      .default(sql`'{}'::uuid[]`),
    fallbackPolicy: jsonb("fallback_policy")
      .notNull()
      .default(
        sql`'{"on_unknown_reply":"reprompt","max_reprompts":2,"on_timeout_hours":24,"on_exhaust":"handoff"}'::jsonb`,
      ),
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
      "flows_status_check",
      sql`${table.status} IN ('draft', 'active', 'archived')`,
    ),
    check(
      "flows_runs_on_check",
      sql`${table.appliesToAllNumbers} OR cardinality(${table.whatsappConfigIds}) > 0 OR ${table.status} <> 'active'`,
    ),
    check(
      "flows_trigger_type_check",
      sql`${table.triggerType} IN ('keyword', 'first_inbound_message', 'manual')`,
    ),
    index("idx_flows_active_trigger")
      .on(table.userId, table.triggerType)
      .where(sql`${table.status} = 'active'`),
    index("idx_flows_account").on(table.accountId),
    index("idx_flows_account_active")
      .on(table.accountId)
      .where(sql`${table.status} = 'active'`),
  ],
);

export const flowNodes = pgTable(
  "flow_nodes",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    flowId: uuid("flow_id")
      .notNull()
      .references(() => flows.id, { onDelete: "cascade" }),
    nodeKey: text("node_key").notNull(),
    nodeType: text("node_type").notNull(),
    config: jsonb("config")
      .notNull()
      .default(sql`'{}'::jsonb`),
    positionX: integer("position_x").notNull().default(0),
    positionY: integer("position_y").notNull().default(0),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    check(
      "flow_nodes_node_type_check",
      sql`${table.nodeType} IN ('start', 'send_buttons', 'send_list', 'send_message', 'send_media', 'collect_input', 'condition', 'set_tag', 'handoff', 'http_fetch', 'end')`,
    ),
    unique("flow_nodes_flow_id_node_key_key").on(table.flowId, table.nodeKey),
    index("idx_flow_nodes_flow").on(table.flowId),
  ],
);

export const flowRuns = pgTable(
  "flow_runs",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    flowId: uuid("flow_id")
      .notNull()
      .references(() => flows.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    accountId: uuid("account_id")
      .notNull()
      .references(() => accounts.id, { onDelete: "cascade" }),
    contactId: uuid("contact_id").references(() => contacts.id, {
      onDelete: "set null",
    }),
    conversationId: uuid("conversation_id").references(() => conversations.id, {
      onDelete: "set null",
    }),
    status: text("status").notNull().default("active"),
    currentNodeKey: text("current_node_key"),
    lastPromptMessageId: uuid("last_prompt_message_id").references(
      () => messages.id,
      { onDelete: "set null" },
    ),
    vars: jsonb("vars")
      .notNull()
      .default(sql`'{}'::jsonb`),
    repromptCount: integer("reprompt_count").notNull().default(0),
    transitionSeq: integer("transition_seq").notNull().default(0),
    startedAt: timestamp("started_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    lastAdvancedAt: timestamp("last_advanced_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    endedAt: timestamp("ended_at", { withTimezone: true }),
    endReason: text("end_reason"),
  },
  (table) => [
    check(
      "flow_runs_status_check",
      sql`${table.status} IN ('active', 'completed', 'handed_off', 'timed_out', 'paused_by_agent', 'cancelled', 'failed')`,
    ),
    uniqueIndex("idx_one_active_run_per_conversation")
      .on(table.accountId, table.conversationId)
      .where(sql`${table.status} = 'active' AND ${table.conversationId} IS NOT NULL`),
    index("idx_flow_runs_active_advanced")
      .on(table.lastAdvancedAt)
      .where(sql`${table.status} = 'active'`),
    index("idx_flow_runs_flow_started").on(table.flowId, desc(table.startedAt)),
    index("idx_flow_runs_account").on(table.accountId),
  ],
);

export const flowRunEvents = pgTable(
  "flow_run_events",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    flowRunId: uuid("flow_run_id")
      .notNull()
      .references(() => flowRuns.id, { onDelete: "cascade" }),
    eventType: text("event_type").notNull(),
    nodeKey: text("node_key"),
    payload: jsonb("payload")
      .notNull()
      .default(sql`'{}'::jsonb`),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    check(
      "flow_run_events_event_type_check",
      sql`${table.eventType} IN ('started', 'node_entered', 'message_sent', 'reply_received', 'fallback_fired', 'handoff', 'timeout', 'error', 'completed')`,
    ),
    index("idx_flow_run_events_run_type").on(table.flowRunId, table.eventType),
    index("idx_flow_run_events_run_time").on(
      table.flowRunId,
      desc(table.createdAt),
    ),
  ],
);
