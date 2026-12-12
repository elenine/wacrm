CREATE TYPE "public"."number_role_enum" AS ENUM('manager', 'agent', 'viewer');--> statement-breakpoint
CREATE TABLE "whatsapp_number_members" (
	"account_id" uuid NOT NULL,
	"whatsapp_config_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"role" "number_role_enum" NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "whatsapp_number_members_whatsapp_config_id_user_id_pk" PRIMARY KEY("whatsapp_config_id","user_id")
);
--> statement-breakpoint
CREATE TABLE "whatsapp_number_settings" (
	"whatsapp_config_id" uuid PRIMARY KEY NOT NULL,
	"account_id" uuid NOT NULL,
	"color" text DEFAULT 'violet' NOT NULL,
	"avatar_url" text,
	"timezone" text DEFAULT 'UTC' NOT NULL,
	"business_hours_enabled" boolean DEFAULT false NOT NULL,
	"business_hours" jsonb,
	"closed_dates" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"away_message_enabled" boolean DEFAULT false NOT NULL,
	"away_message_text" text,
	"auto_assign_mode" text DEFAULT 'off' NOT NULL,
	"auto_assign_eligible_user_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"auto_assign_cursor" uuid,
	"reply_target_minutes" integer,
	"welcome_mode" text DEFAULT 'none' NOT NULL,
	"welcome_message_text" text,
	"welcome_flow_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "wns_color_check" CHECK ("whatsapp_number_settings"."color" IN ('violet','emerald','amber','blue','rose','yellow','cyan','slate')),
	CONSTRAINT "wns_auto_assign_mode_check" CHECK ("whatsapp_number_settings"."auto_assign_mode" IN ('off','round_robin','least_busy')),
	CONSTRAINT "wns_reply_target_check" CHECK ("whatsapp_number_settings"."reply_target_minutes" IS NULL OR "whatsapp_number_settings"."reply_target_minutes" BETWEEN 1 AND 1440),
	CONSTRAINT "wns_welcome_mode_check" CHECK ("whatsapp_number_settings"."welcome_mode" IN ('none','message','flow'))
);
--> statement-breakpoint
CREATE TABLE "ai_number_agents" (
	"whatsapp_config_id" uuid PRIMARY KEY NOT NULL,
	"account_id" uuid NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"inherit_prompt" boolean DEFAULT true NOT NULL,
	"system_prompt" text,
	"auto_reply_enabled" boolean DEFAULT false NOT NULL,
	"auto_reply_max_per_conversation" integer DEFAULT 3 NOT NULL,
	"handoff_agent_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ai_number_agents_auto_reply_max_check" CHECK ("ai_number_agents"."auto_reply_max_per_conversation" BETWEEN 1 AND 20)
);
--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "must_change_password" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "account_invitations" ADD COLUMN "number_access" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "conversations" ADD COLUMN "away_message_sent_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "automations" ADD COLUMN "applies_to_all_numbers" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "automations" ADD COLUMN "whatsapp_config_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL;--> statement-breakpoint
ALTER TABLE "flows" ADD COLUMN "applies_to_all_numbers" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "flows" ADD COLUMN "whatsapp_config_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL;--> statement-breakpoint
ALTER TABLE "ai_knowledge_chunks" ADD COLUMN "whatsapp_config_id" uuid;--> statement-breakpoint
ALTER TABLE "ai_knowledge_documents" ADD COLUMN "whatsapp_config_id" uuid;--> statement-breakpoint
ALTER TABLE "whatsapp_number_members" ADD CONSTRAINT "whatsapp_number_members_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "whatsapp_number_members" ADD CONSTRAINT "whatsapp_number_members_whatsapp_config_id_whatsapp_config_id_fk" FOREIGN KEY ("whatsapp_config_id") REFERENCES "public"."whatsapp_config"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "whatsapp_number_members" ADD CONSTRAINT "whatsapp_number_members_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "whatsapp_number_settings" ADD CONSTRAINT "whatsapp_number_settings_whatsapp_config_id_whatsapp_config_id_fk" FOREIGN KEY ("whatsapp_config_id") REFERENCES "public"."whatsapp_config"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "whatsapp_number_settings" ADD CONSTRAINT "whatsapp_number_settings_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "whatsapp_number_settings" ADD CONSTRAINT "whatsapp_number_settings_welcome_flow_id_flows_id_fk" FOREIGN KEY ("welcome_flow_id") REFERENCES "public"."flows"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_number_agents" ADD CONSTRAINT "ai_number_agents_whatsapp_config_id_whatsapp_config_id_fk" FOREIGN KEY ("whatsapp_config_id") REFERENCES "public"."whatsapp_config"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_number_agents" ADD CONSTRAINT "ai_number_agents_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_number_agents" ADD CONSTRAINT "ai_number_agents_handoff_agent_id_users_id_fk" FOREIGN KEY ("handoff_agent_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "idx_wnm_account_user" ON "whatsapp_number_members" USING btree ("account_id","user_id");--> statement-breakpoint
CREATE INDEX "idx_wns_account" ON "whatsapp_number_settings" USING btree ("account_id");--> statement-breakpoint
CREATE INDEX "ai_number_agents_account_id_idx" ON "ai_number_agents" USING btree ("account_id");--> statement-breakpoint
ALTER TABLE "ai_knowledge_chunks" ADD CONSTRAINT "ai_knowledge_chunks_whatsapp_config_id_whatsapp_config_id_fk" FOREIGN KEY ("whatsapp_config_id") REFERENCES "public"."whatsapp_config"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_knowledge_documents" ADD CONSTRAINT "ai_knowledge_documents_whatsapp_config_id_whatsapp_config_id_fk" FOREIGN KEY ("whatsapp_config_id") REFERENCES "public"."whatsapp_config"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "automations" ADD CONSTRAINT "automations_runs_on_check" CHECK ("automations"."applies_to_all_numbers" OR cardinality("automations"."whatsapp_config_ids") > 0 OR "automations"."is_active" = FALSE);--> statement-breakpoint
ALTER TABLE "flows" ADD CONSTRAINT "flows_runs_on_check" CHECK ("flows"."applies_to_all_numbers" OR cardinality("flows"."whatsapp_config_ids") > 0 OR "flows"."status" <> 'active');