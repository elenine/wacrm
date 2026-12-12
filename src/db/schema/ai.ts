import { type SQL, desc, sql } from "drizzle-orm";
import {
  boolean,
  check,
  customType,
  index,
  integer,
  pgTable,
  text,
  timestamp,
  uuid,
  vector,
} from "drizzle-orm/pg-core";
import { accounts } from "./accounts";
import { users } from "./auth";
import { conversations } from "./crm";
import { whatsappConfig } from "./whatsapp";

const tsvector = customType<{ data: string }>({
  dataType() {
    return "tsvector";
  },
});

export const aiConfigs = pgTable(
  "ai_configs",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    accountId: uuid("account_id")
      .notNull()
      .unique()
      .references(() => accounts.id, { onDelete: "cascade" }),
    createdBy: uuid("created_by").references(() => users.id, {
      onDelete: "set null",
    }),
    provider: text("provider").notNull(),
    model: text("model").notNull(),
    baseUrl: text("base_url"),
    apiKey: text("api_key").notNull(),
    embeddingsApiKey: text("embeddings_api_key"),
    systemPrompt: text("system_prompt"),
    isActive: boolean("is_active").notNull().default(false),
    autoReplyEnabled: boolean("auto_reply_enabled").notNull().default(false),
    autoReplyMaxPerConversation: integer("auto_reply_max_per_conversation")
      .notNull()
      .default(3),
    handoffAgentId: uuid("handoff_agent_id").references(() => users.id, {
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
      "ai_configs_provider_check",
      sql`${table.provider} IN ('openai', 'anthropic', 'openai_compatible')`,
    ),
    check(
      "ai_configs_openai_compatible_base_url_check",
      sql`${table.provider} <> 'openai_compatible' OR (${table.baseUrl} IS NOT NULL AND btrim(${table.baseUrl}) <> '')`,
    ),
    check(
      "ai_configs_auto_reply_max_check",
      sql`${table.autoReplyMaxPerConversation} BETWEEN 1 AND 20`,
    ),
  ],
);

export const aiKnowledgeDocuments = pgTable(
  "ai_knowledge_documents",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    accountId: uuid("account_id")
      .notNull()
      .references(() => accounts.id, { onDelete: "cascade" }),
    createdBy: uuid("created_by").references(() => users.id, {
      onDelete: "set null",
    }),
    whatsappConfigId: uuid("whatsapp_config_id").references(
      () => whatsappConfig.id,
      { onDelete: "cascade" },
    ),
    title: text("title").notNull(),
    content: text("content").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    index("ai_knowledge_documents_account_id_idx").on(table.accountId),
  ],
);

export const aiKnowledgeChunks = pgTable(
  "ai_knowledge_chunks",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    documentId: uuid("document_id")
      .notNull()
      .references(() => aiKnowledgeDocuments.id, { onDelete: "cascade" }),
    accountId: uuid("account_id")
      .notNull()
      .references(() => accounts.id, { onDelete: "cascade" }),
    whatsappConfigId: uuid("whatsapp_config_id").references(
      () => whatsappConfig.id,
      { onDelete: "cascade" },
    ),
    chunkIndex: integer("chunk_index").notNull().default(0),
    content: text("content").notNull(),
    fts: tsvector("fts").generatedAlwaysAs(
      (): SQL => sql`to_tsvector('simple', content)`,
    ),
    embedding: vector("embedding", { dimensions: 1536 }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    index("ai_knowledge_chunks_account_id_idx").on(table.accountId),
    index("ai_knowledge_chunks_document_id_idx").on(table.documentId),
    index("ai_knowledge_chunks_fts_idx").using("gin", table.fts),
    index("ai_knowledge_chunks_embedding_idx").using(
      "hnsw",
      table.embedding.op("vector_cosine_ops"),
    ),
  ],
);

export const aiUsageLog = pgTable(
  "ai_usage_log",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    accountId: uuid("account_id")
      .notNull()
      .references(() => accounts.id, { onDelete: "cascade" }),
    conversationId: uuid("conversation_id").references(() => conversations.id, {
      onDelete: "set null",
    }),
    mode: text("mode").notNull(),
    provider: text("provider").notNull(),
    model: text("model").notNull(),
    promptTokens: integer("prompt_tokens").notNull().default(0),
    completionTokens: integer("completion_tokens").notNull().default(0),
    totalTokens: integer("total_tokens").notNull().default(0),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    check(
      "ai_usage_log_mode_check",
      sql`${table.mode} IN ('auto_reply', 'draft')`,
    ),
    check(
      "ai_usage_log_provider_check",
      sql`${table.provider} IN ('openai', 'anthropic', 'openai_compatible')`,
    ),
    index("idx_ai_usage_log_account_created").on(
      table.accountId,
      desc(table.createdAt),
    ),
  ],
);

export const aiNumberAgents = pgTable(
  "ai_number_agents",
  {
    whatsappConfigId: uuid("whatsapp_config_id")
      .primaryKey()
      .references(() => whatsappConfig.id, { onDelete: "cascade" }),
    accountId: uuid("account_id")
      .notNull()
      .references(() => accounts.id, { onDelete: "cascade" }),
    enabled: boolean("enabled").notNull().default(true),
    inheritPrompt: boolean("inherit_prompt").notNull().default(true),
    systemPrompt: text("system_prompt"),
    autoReplyEnabled: boolean("auto_reply_enabled").notNull().default(false),
    autoReplyMaxPerConversation: integer("auto_reply_max_per_conversation")
      .notNull()
      .default(3),
    handoffAgentId: uuid("handoff_agent_id").references(() => users.id, {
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
      "ai_number_agents_auto_reply_max_check",
      sql`${table.autoReplyMaxPerConversation} BETWEEN 1 AND 20`,
    ),
    index("ai_number_agents_account_id_idx").on(table.accountId),
  ],
);
