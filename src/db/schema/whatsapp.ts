import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  index,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { accounts } from "./accounts";
import { users } from "./auth";

export const whatsappConfig = pgTable(
  "whatsapp_config",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    accountId: uuid("account_id")
      .notNull()
      .references(() => accounts.id, { onDelete: "cascade" }),
    phoneNumberId: text("phone_number_id").notNull().unique(),
    wabaId: text("waba_id"),
    accessToken: text("access_token").notNull(),
    verifyToken: text("verify_token"),
    status: text("status").notNull().default("disconnected"),
    connectedAt: timestamp("connected_at", { withTimezone: true }),
    registeredAt: timestamp("registered_at", { withTimezone: true }),
    subscribedAppsAt: timestamp("subscribed_apps_at", { withTimezone: true }),
    lastRegistrationError: text("last_registration_error"),
    mirrorInboundMedia: boolean("mirror_inbound_media")
      .notNull()
      .default(true),
    languagePickerEnabled: boolean("language_picker_enabled")
      .notNull()
      .default(false),
    label: text("label"),
    displayPhoneNumber: text("display_phone_number"),
    verifiedName: text("verified_name"),
    isDefault: boolean("is_default").notNull().default(false),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow(),
  },
  (table) => [
    check(
      "whatsapp_config_status_check",
      sql`${table.status} IN ('connected', 'disconnected')`,
    ),
    uniqueIndex("idx_whatsapp_config_one_default_per_account")
      .on(table.accountId)
      .where(sql`${table.isDefault} = TRUE`),
    index("idx_whatsapp_config_registered_at")
      .on(table.registeredAt)
      .where(sql`${table.registeredAt} IS NULL`),
    index("idx_whatsapp_config_account").on(table.accountId),
  ],
);

export const messageTemplates = pgTable(
  "message_templates",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    accountId: uuid("account_id")
      .notNull()
      .references(() => accounts.id, { onDelete: "cascade" }),
    wabaId: text("waba_id"),
    name: text("name").notNull(),
    category: text("category").notNull().default("Marketing"),
    language: text("language").default("en_US"),
    headerType: text("header_type"),
    headerContent: text("header_content"),
    headerHandle: text("header_handle"),
    headerMediaUrl: text("header_media_url"),
    bodyText: text("body_text").notNull(),
    footerText: text("footer_text"),
    buttons: jsonb("buttons"),
    sampleValues: jsonb("sample_values"),
    status: text("status").default("DRAFT"),
    metaTemplateId: text("meta_template_id"),
    rejectionReason: text("rejection_reason"),
    qualityScore: text("quality_score"),
    submissionError: text("submission_error"),
    lastSubmittedAt: timestamp("last_submitted_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow(),
  },
  (table) => [
    check(
      "message_templates_category_check",
      sql`${table.category} IN ('Marketing', 'Utility', 'Authentication')`,
    ),
    check(
      "message_templates_header_type_check",
      sql`${table.headerType} IS NULL OR ${table.headerType} IN ('text', 'image', 'video', 'document')`,
    ),
    check(
      "message_templates_quality_score_check",
      sql`${table.qualityScore} IS NULL OR ${table.qualityScore} IN ('GREEN', 'YELLOW', 'RED')`,
    ),
    check(
      "message_templates_status_meta_check",
      sql`${table.status} IN ('DRAFT', 'PENDING', 'APPROVED', 'REJECTED', 'PAUSED', 'DISABLED', 'IN_APPEAL', 'PENDING_DELETION')`,
    ),
    check(
      "message_templates_buttons_shape_check",
      sql`${table.buttons} IS NULL OR (jsonb_typeof(${table.buttons}) = 'array' AND jsonb_array_length(${table.buttons}) <= 10)`,
    ),
    uniqueIndex("message_templates_account_waba_name_language_key").on(
      table.accountId,
      sql`COALESCE(${table.wabaId}, '')`,
      table.name,
      table.language,
    ),
    index("idx_message_templates_meta_template_id")
      .on(table.metaTemplateId)
      .where(sql`${table.metaTemplateId} IS NOT NULL`),
    index("idx_message_templates_account").on(table.accountId),
    index("idx_message_templates_account_waba").on(
      table.accountId,
      table.wabaId,
    ),
  ],
);

export const quickReplies = pgTable(
  "quick_replies",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    accountId: uuid("account_id")
      .notNull()
      .references(() => accounts.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    title: text("title").notNull(),
    kind: text("kind").notNull().default("text"),
    contentText: text("content_text"),
    interactivePayload: jsonb("interactive_payload"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    check(
      "quick_replies_kind_check",
      sql`${table.kind} IN ('text', 'interactive')`,
    ),
    check(
      "quick_replies_content_matches_kind",
      sql`(${table.kind} = 'text' AND ${table.contentText} IS NOT NULL AND btrim(${table.contentText}) <> '') OR (${table.kind} = 'interactive' AND ${table.interactivePayload} IS NOT NULL)`,
    ),
    index("idx_quick_replies_account").on(table.accountId),
  ],
);
