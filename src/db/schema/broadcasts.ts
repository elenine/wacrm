import { sql } from "drizzle-orm";
import {
  check,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { accounts } from "./accounts";
import { users } from "./auth";
import { contacts } from "./crm";
import { whatsappConfig } from "./whatsapp";

export const broadcasts = pgTable(
  "broadcasts",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    accountId: uuid("account_id")
      .notNull()
      .references(() => accounts.id, { onDelete: "cascade" }),
    whatsappConfigId: uuid("whatsapp_config_id").references(
      () => whatsappConfig.id,
      { onDelete: "set null" },
    ),
    name: text("name").notNull(),
    templateName: text("template_name").notNull(),
    templateLanguage: text("template_language").notNull().default("en_US"),
    templateVariables: jsonb("template_variables"),
    audienceFilter: jsonb("audience_filter"),
    scheduledAt: timestamp("scheduled_at", { withTimezone: true }),
    status: text("status").notNull().default("draft"),
    totalRecipients: integer("total_recipients").default(0),
    sentCount: integer("sent_count").default(0),
    deliveredCount: integer("delivered_count").default(0),
    readCount: integer("read_count").default(0),
    repliedCount: integer("replied_count").default(0),
    failedCount: integer("failed_count").default(0),
    deliveryLockedAt: timestamp("delivery_locked_at", { withTimezone: true }),
    deliveryLeaseUntil: timestamp("delivery_lease_until", {
      withTimezone: true,
    }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow(),
  },
  (table) => [
    check(
      "broadcasts_status_check",
      sql`${table.status} IN ('draft', 'scheduled', 'sending', 'sent', 'failed')`,
    ),
    index("idx_broadcasts_account").on(table.accountId),
    index("idx_broadcasts_account_whatsapp_config").on(
      table.accountId,
      table.whatsappConfigId,
    ),
  ],
);

export const broadcastRecipients = pgTable(
  "broadcast_recipients",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    broadcastId: uuid("broadcast_id")
      .notNull()
      .references(() => broadcasts.id, { onDelete: "cascade" }),
    contactId: uuid("contact_id").references(() => contacts.id, {
      onDelete: "set null",
    }),
    status: text("status").notNull().default("pending"),
    sentAt: timestamp("sent_at", { withTimezone: true }),
    deliveredAt: timestamp("delivered_at", { withTimezone: true }),
    readAt: timestamp("read_at", { withTimezone: true }),
    repliedAt: timestamp("replied_at", { withTimezone: true }),
    errorMessage: text("error_message"),
    whatsappMessageId: text("whatsapp_message_id"),
    templateParams: jsonb("template_params"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow(),
  },
  (table) => [
    check(
      "broadcast_recipients_status_check",
      sql`${table.status} IN ('pending', 'sent', 'delivered', 'read', 'replied', 'failed')`,
    ),
    uniqueIndex("idx_broadcast_recipients_wamid")
      .on(table.whatsappMessageId)
      .where(sql`${table.whatsappMessageId} IS NOT NULL`),
    index("idx_broadcast_recipients_broadcast").on(table.broadcastId),
    index("idx_broadcast_recipients_broadcast_status").on(
      table.broadcastId,
      table.status,
    ),
  ],
);
