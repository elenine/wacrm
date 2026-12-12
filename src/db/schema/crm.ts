import { type SQL, desc, sql } from "drizzle-orm";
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
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { accounts } from "./accounts";
import { users } from "./auth";
import { whatsappConfig } from "./whatsapp";

export const contacts = pgTable(
  "contacts",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    accountId: uuid("account_id")
      .notNull()
      .references(() => accounts.id, { onDelete: "cascade" }),
    phone: text("phone").notNull(),
    phoneNormalized: text("phone_normalized").generatedAlwaysAs(
      (): SQL => sql.raw("regexp_replace(phone, '\\D', '', 'g')"),
    ),
    waUserId: text("wa_user_id"),
    waParentUserId: text("wa_parent_user_id"),
    waUsername: text("wa_username"),
    name: text("name"),
    email: text("email"),
    company: text("company"),
    avatarUrl: text("avatar_url"),
    preferredLanguage: text("preferred_language"),
    languagePromptedAt: timestamp("language_prompted_at", {
      withTimezone: true,
    }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow(),
  },
  (table) => [
    check(
      "contacts_preferred_language_check",
      sql`${table.preferredLanguage} IS NULL OR ${table.preferredLanguage} IN ('en', 'si', 'ta')`,
    ),
    uniqueIndex("idx_contacts_account_phone_normalized")
      .on(table.accountId, table.phoneNormalized)
      .where(sql`${table.phoneNormalized} <> ''`),
    uniqueIndex("idx_contacts_account_wa_user_id")
      .on(table.accountId, table.waUserId)
      .where(sql`${table.waUserId} IS NOT NULL`),
    index("idx_contacts_user_id").on(table.userId),
    index("idx_contacts_phone").on(table.phone),
    index("idx_contacts_account").on(table.accountId),
  ],
);

export const tags = pgTable(
  "tags",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    accountId: uuid("account_id")
      .notNull()
      .references(() => accounts.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    color: text("color").notNull().default("#3b82f6"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow(),
  },
  (table) => [index("idx_tags_account").on(table.accountId)],
);

export const contactTags = pgTable(
  "contact_tags",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    contactId: uuid("contact_id")
      .notNull()
      .references(() => contacts.id, { onDelete: "cascade" }),
    tagId: uuid("tag_id")
      .notNull()
      .references(() => tags.id, { onDelete: "cascade" }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow(),
  },
  (table) => [
    unique("contact_tags_contact_id_tag_id_key").on(
      table.contactId,
      table.tagId,
    ),
    index("idx_contact_tags_contact").on(table.contactId),
    index("idx_contact_tags_tag").on(table.tagId),
  ],
);

export const customFields = pgTable(
  "custom_fields",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    accountId: uuid("account_id")
      .notNull()
      .references(() => accounts.id, { onDelete: "cascade" }),
    fieldName: text("field_name").notNull(),
    fieldType: text("field_type").notNull().default("text"),
    fieldOptions: jsonb("field_options"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow(),
  },
  (table) => [index("idx_custom_fields_account").on(table.accountId)],
);

export const contactCustomValues = pgTable(
  "contact_custom_values",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    contactId: uuid("contact_id")
      .notNull()
      .references(() => contacts.id, { onDelete: "cascade" }),
    customFieldId: uuid("custom_field_id")
      .notNull()
      .references(() => customFields.id, { onDelete: "cascade" }),
    value: text("value"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow(),
  },
  (table) => [
    unique("contact_custom_values_contact_id_custom_field_id_key").on(
      table.contactId,
      table.customFieldId,
    ),
  ],
);

export const contactNotes = pgTable(
  "contact_notes",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    contactId: uuid("contact_id")
      .notNull()
      .references(() => contacts.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    accountId: uuid("account_id")
      .notNull()
      .references(() => accounts.id, { onDelete: "cascade" }),
    noteText: text("note_text").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow(),
  },
  (table) => [index("idx_contact_notes_account").on(table.accountId)],
);

export const conversations = pgTable(
  "conversations",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    accountId: uuid("account_id")
      .notNull()
      .references(() => accounts.id, { onDelete: "cascade" }),
    contactId: uuid("contact_id")
      .notNull()
      .references(() => contacts.id, { onDelete: "cascade" }),
    whatsappConfigId: uuid("whatsapp_config_id").references(
      () => whatsappConfig.id,
      { onDelete: "set null" },
    ),
    status: text("status").notNull().default("open"),
    assignedAgentId: uuid("assigned_agent_id"),
    lastMessageText: text("last_message_text"),
    lastMessageAt: timestamp("last_message_at", { withTimezone: true }),
    unreadCount: integer("unread_count").default(0),
    aiAutoreplyDisabled: boolean("ai_autoreply_disabled")
      .notNull()
      .default(false),
    aiReplyCount: integer("ai_reply_count").notNull().default(0),
    aiHandoffSummary: text("ai_handoff_summary"),
    firstInboundAt: timestamp("first_inbound_at", { withTimezone: true }),
    lastInboundAt: timestamp("last_inbound_at", { withTimezone: true }),
    lastReplyAt: timestamp("last_reply_at", { withTimezone: true }),
    awayMessageSentAt: timestamp("away_message_sent_at", {
      withTimezone: true,
    }),
    closedAt: timestamp("closed_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow(),
  },
  (table) => [
    check(
      "conversations_status_check",
      sql`${table.status} IN ('open', 'pending', 'closed')`,
    ),
    uniqueIndex("idx_conversations_account_contact_config")
      .on(table.accountId, table.contactId, table.whatsappConfigId)
      .where(sql`${table.whatsappConfigId} IS NOT NULL`),
    index("idx_conversations_user_id").on(table.userId),
    index("idx_conversations_contact_id").on(table.contactId),
    index("idx_conversations_account").on(table.accountId),
    index("idx_conversations_account_created").on(
      table.accountId,
      table.createdAt,
    ),
    index("idx_conversations_account_closed")
      .on(table.accountId, table.closedAt)
      .where(sql`${table.closedAt} IS NOT NULL`),
    index("idx_conversations_account_awaiting")
      .on(table.accountId, table.lastInboundAt)
      .where(sql`${table.status} <> 'closed' AND ${table.lastInboundAt} IS NOT NULL`),
    index("idx_conversations_account_whatsapp_config").on(
      table.accountId,
      table.whatsappConfigId,
      desc(table.lastMessageAt),
    ),
  ],
);

export const messages = pgTable(
  "messages",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    conversationId: uuid("conversation_id")
      .notNull()
      .references(() => conversations.id, { onDelete: "cascade" }),
    senderType: text("sender_type").notNull(),
    senderId: uuid("sender_id"),
    contentType: text("content_type").notNull().default("text"),
    contentText: text("content_text"),
    mediaUrl: text("media_url"),
    mediaType: text("media_type"),
    templateName: text("template_name"),
    messageId: text("message_id"),
    status: text("status").notNull().default("sent"),
    replyToMessageId: uuid("reply_to_message_id").references(
      (): AnyPgColumn => messages.id,
      { onDelete: "set null" },
    ),
    interactiveReplyId: text("interactive_reply_id"),
    interactivePayload: jsonb("interactive_payload"),
    aiGenerated: boolean("ai_generated").notNull().default(false),
    errorCode: integer("error_code"),
    errorTitle: text("error_title"),
    errorDetails: text("error_details"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow(),
  },
  (table) => [
    check(
      "messages_sender_type_check",
      sql`${table.senderType} IN ('customer', 'agent', 'bot')`,
    ),
    check(
      "messages_content_type_check",
      sql`${table.contentType} IN ('text', 'image', 'document', 'audio', 'video', 'location', 'template', 'interactive')`,
    ),
    check(
      "messages_status_check",
      sql`${table.status} IN ('sending', 'sent', 'delivered', 'read', 'failed')`,
    ),
    uniqueIndex("idx_messages_conversation_message_id").on(
      table.conversationId,
      table.messageId,
    ),
    index("idx_messages_conversation").on(table.conversationId),
    index("idx_messages_message_id").on(table.messageId),
    index("idx_messages_reply_to")
      .on(table.replyToMessageId)
      .where(sql`${table.replyToMessageId} IS NOT NULL`),
    index("idx_messages_conversation_created").on(
      table.conversationId,
      table.createdAt,
    ),
  ],
);

export const messageReactions = pgTable(
  "message_reactions",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    messageId: uuid("message_id")
      .notNull()
      .references(() => messages.id, { onDelete: "cascade" }),
    conversationId: uuid("conversation_id")
      .notNull()
      .references(() => conversations.id, { onDelete: "cascade" }),
    actorType: text("actor_type").notNull(),
    actorId: uuid("actor_id"),
    emoji: text("emoji").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    check(
      "message_reactions_actor_type_check",
      sql`${table.actorType} IN ('customer', 'agent')`,
    ),
    unique("message_reactions_message_id_actor_type_actor_id_key").on(
      table.messageId,
      table.actorType,
      table.actorId,
    ),
    uniqueIndex("idx_message_reactions_one_agent_reaction")
      .on(table.messageId)
      .where(sql`${table.actorType} = 'agent'`),
    index("idx_message_reactions_conversation").on(table.conversationId),
    index("idx_message_reactions_message").on(table.messageId),
  ],
);

export const pendingMessageStatuses = pgTable(
  "pending_message_statuses",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    accountId: uuid("account_id")
      .notNull()
      .references(() => accounts.id, { onDelete: "cascade" }),
    wamid: text("wamid").notNull(),
    status: text("status").notNull(),
    errorCode: integer("error_code"),
    errorTitle: text("error_title"),
    errorDetails: text("error_details"),
    statusAt: timestamp("status_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    unique("pending_message_statuses_account_wamid_status_key").on(
      table.accountId,
      table.wamid,
      table.status,
    ),
    index("idx_pending_message_statuses_created_at").on(table.createdAt),
  ],
);

export const notifications = pgTable(
  "notifications",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    accountId: uuid("account_id")
      .notNull()
      .references(() => accounts.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    type: text("type").notNull().default("conversation_assigned"),
    conversationId: uuid("conversation_id").references(() => conversations.id, {
      onDelete: "cascade",
    }),
    contactId: uuid("contact_id").references(() => contacts.id, {
      onDelete: "set null",
    }),
    actorUserId: uuid("actor_user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    title: text("title").notNull(),
    body: text("body"),
    readAt: timestamp("read_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    check(
      "notifications_type_check",
      sql`${table.type} IN ('conversation_assigned')`,
    ),
    index("idx_notifications_user_created").on(
      table.userId,
      desc(table.createdAt),
    ),
    index("idx_notifications_user_unread")
      .on(table.userId)
      .where(sql`${table.readAt} IS NULL`),
  ],
);
