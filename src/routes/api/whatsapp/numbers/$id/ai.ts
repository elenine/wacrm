import { and, eq, sql } from "drizzle-orm";
import { createFileRoute } from "@tanstack/react-router";
import { aiNumberAgents } from "@/db/schema";
import { DbServiceError } from "@/db/services/errors";
import { userHasNumberRole } from "@/db/services/number-access";
import { isUuid } from "@/lib/api/v1/pagination";
import {
  ForbiddenError,
  getCurrentAccount,
  toErrorResponse,
} from "@/lib/auth/account";
import { requireNumberRole } from "@/lib/auth/number-access";
import {
  DEFAULT_NUMBER_AGENT,
  rowToNumberAgent,
  type NumberAgent,
} from "@/lib/ai/number-agent";
import { getT } from "@/lib/i18n/translate";

const t = getT("LibErrors.numbers");
const MAX_PROMPT = 8000;

function serialize(agent: NumberAgent, configured: boolean) {
  return {
    configured,
    enabled: agent.enabled,
    inherit_prompt: agent.inheritPrompt,
    system_prompt: agent.systemPrompt,
    auto_reply_enabled: agent.autoReplyEnabled,
    auto_reply_max_per_conversation: agent.autoReplyMaxPerConversation,
    handoff_agent_id: agent.handoffAgentId,
  };
}

// Per-number AI agent (the provider and API key stay workspace-wide).
export const Route = createFileRoute("/api/whatsapp/numbers/$id/ai")({
  server: {
    handlers: {
      GET: async ({ request, params }) => {
        try {
          const ctx = await getCurrentAccount(request);
          if (!isUuid(params.id)) throw new ForbiddenError();
          await requireNumberRole(ctx, params.id, "manager");
          const [row] = await ctx.db
            .select()
            .from(aiNumberAgents)
            .where(
              and(
                eq(aiNumberAgents.whatsappConfigId, params.id),
                eq(aiNumberAgents.accountId, ctx.accountId),
              ),
            )
            .limit(1);
          return Response.json({
            agent: row
              ? serialize(rowToNumberAgent(row), true)
              : serialize(DEFAULT_NUMBER_AGENT, false),
          });
        } catch (err) {
          return toErrorResponse(err);
        }
      },

      PUT: async ({ request, params }) => {
        try {
          const ctx = await getCurrentAccount(request);
          if (!isUuid(params.id)) throw new ForbiddenError();
          await requireNumberRole(ctx, params.id, "manager");

          const body = (await request.json().catch(() => null)) as Record<
            string,
            unknown
          > | null;
          if (!body || typeof body !== "object" || Array.isArray(body)) {
            return Response.json({ error: "Invalid JSON body" }, { status: 400 });
          }
          const bad = (detail: string) =>
            new DbServiceError(400, "invalid_agent", t("settingsInvalid", { detail }));

          const patch: Partial<typeof aiNumberAgents.$inferInsert> = {};
          for (const [key, col] of [
            ["enabled", "enabled"],
            ["inherit_prompt", "inheritPrompt"],
            ["auto_reply_enabled", "autoReplyEnabled"],
          ] as const) {
            if (key in body) {
              if (typeof body[key] !== "boolean") throw bad(key);
              patch[col] = body[key] as boolean;
            }
          }
          if ("system_prompt" in body) {
            const v = body.system_prompt;
            if (v !== null && (typeof v !== "string" || v.length > MAX_PROMPT)) {
              throw bad("system_prompt");
            }
            patch.systemPrompt = typeof v === "string" && v.trim() ? v : null;
          }
          if ("auto_reply_max_per_conversation" in body) {
            const v = body.auto_reply_max_per_conversation;
            if (!Number.isInteger(v) || (v as number) < 1 || (v as number) > 20) {
              throw bad("auto_reply_max_per_conversation");
            }
            patch.autoReplyMaxPerConversation = v as number;
          }
          if ("handoff_agent_id" in body) {
            const v = body.handoff_agent_id;
            if (v !== null && (typeof v !== "string" || !isUuid(v))) {
              throw bad("handoff_agent_id");
            }
            if (v) {
              // The handoff target must be able to work on this number.
              const ok = await userHasNumberRole(
                ctx.db,
                ctx.accountId,
                v as string,
                params.id,
                "agent",
              );
              if (!ok) throw bad("handoff_agent_id");
            }
            patch.handoffAgentId = v as string | null;
          }

          await ctx.db
            .insert(aiNumberAgents)
            .values({
              whatsappConfigId: params.id,
              accountId: ctx.accountId,
              ...patch,
            })
            .onConflictDoUpdate({
              target: aiNumberAgents.whatsappConfigId,
              set: { ...patch, updatedAt: sql`NOW()` as unknown as Date },
            });

          const [row] = await ctx.db
            .select()
            .from(aiNumberAgents)
            .where(eq(aiNumberAgents.whatsappConfigId, params.id))
            .limit(1);
          return Response.json({
            agent: serialize(row ? rowToNumberAgent(row) : DEFAULT_NUMBER_AGENT, !!row),
          });
        } catch (err) {
          return toErrorResponse(err);
        }
      },
    },
  },
});
