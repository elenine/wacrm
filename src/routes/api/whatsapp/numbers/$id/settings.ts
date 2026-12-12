import { and, eq, sql } from "drizzle-orm";
import { createFileRoute } from "@tanstack/react-router";
import { flows, whatsappConfig, whatsappNumberSettings } from "@/db/schema";
import { serializeFlow } from "@/db/serializers";
import { DbServiceError } from "@/db/services/errors";
import { setDefaultWhatsappConfig } from "@/db/services/whatsapp";
import { isUuid } from "@/lib/api/v1/pagination";
import {
  ForbiddenError,
  getCurrentAccount,
  toErrorResponse,
} from "@/lib/auth/account";
import { requireNumberRole } from "@/lib/auth/number-access";
import { getT } from "@/lib/i18n/translate";
import { runsOnNumber } from "@/lib/numbers/runs-on";
import {
  loadNumberSettings,
  parseNumberSettingsPatch,
  serializeNumberSettings,
} from "@/lib/numbers/settings";

const t = getT("LibErrors.numbers");
const MAX_LABEL = 80;

async function loadConfig(
  ctx: Awaited<ReturnType<typeof getCurrentAccount>>,
  id: string,
) {
  const [cfg] = await ctx.db
    .select()
    .from(whatsappConfig)
    .where(
      and(eq(whatsappConfig.id, id), eq(whatsappConfig.accountId, ctx.accountId)),
    )
    .limit(1);
  return cfg;
}

function serializeIdentity(c: typeof whatsappConfig.$inferSelect) {
  return {
    id: c.id,
    label: c.label ?? null,
    display_phone_number: c.displayPhoneNumber ?? null,
    verified_name: c.verifiedName ?? null,
    status: c.status,
    is_default: c.isDefault,
    language_picker_enabled: c.languagePickerEnabled,
    mirror_inbound_media: c.mirrorInboundMedia,
    registered_at: c.registeredAt?.toISOString() ?? null,
    last_registration_error: c.lastRegistrationError ?? null,
  };
}

export const Route = createFileRoute("/api/whatsapp/numbers/$id/settings")({
  server: {
    handlers: {
      GET: async ({ request, params }) => {
        try {
          const ctx = await getCurrentAccount(request);
          if (!isUuid(params.id)) {
            throw new ForbiddenError();
          }
          await requireNumberRole(ctx, params.id, "manager");
          const cfg = await loadConfig(ctx, params.id);
          if (!cfg) throw new ForbiddenError();
          const settings = await loadNumberSettings(ctx.db, params.id);
          return Response.json({
            number: serializeIdentity(cfg),
            settings: serializeNumberSettings(settings),
          });
        } catch (err) {
          return toErrorResponse(err);
        }
      },

      PUT: async ({ request, params }) => {
        try {
          const ctx = await getCurrentAccount(request);
          if (!isUuid(params.id)) throw new ForbiddenError();
          const access = await requireNumberRole(ctx, params.id, "manager");
          const cfg = await loadConfig(ctx, params.id);
          if (!cfg) throw new ForbiddenError();

          const body = (await request.json().catch(() => null)) as Record<
            string,
            unknown
          > | null;
          if (!body || typeof body !== "object" || Array.isArray(body)) {
            return Response.json({ error: "Invalid JSON body" }, { status: 400 });
          }

          // --- whatsapp_config columns (label / toggles / default) ---
          const configPatch: Partial<typeof whatsappConfig.$inferInsert> = {};
          if ("label" in body) {
            const v = body.label;
            if (v !== null && (typeof v !== "string" || v.length > MAX_LABEL)) {
              throw new DbServiceError(400, "invalid_label", t("settingsInvalid", { detail: "label" }));
            }
            const trimmed = typeof v === "string" ? v.trim() : "";
            configPatch.label = trimmed || null;
          }
          for (const [key, col] of [
            ["language_picker_enabled", "languagePickerEnabled"],
            ["mirror_inbound_media", "mirrorInboundMedia"],
          ] as const) {
            if (key in body) {
              if (typeof body[key] !== "boolean") {
                throw new DbServiceError(400, "invalid_toggle", t("settingsInvalid", { detail: key }));
              }
              configPatch[col] = body[key] as boolean;
            }
          }
          const wantsDefault = body.is_default === true;
          if (wantsDefault && !access.isAdmin) {
            throw new ForbiddenError();
          }

          // --- per-number settings ---
          const parsed = parseNumberSettingsPatch(body);
          if (!parsed.ok) {
            throw new DbServiceError(400, "invalid_settings", parsed.error);
          }
          const patch = parsed.patch;

          const effective = await loadNumberSettings(ctx.db, params.id);
          const nextMode = patch.welcomeMode ?? effective.welcomeMode;
          const nextFlowId =
            "welcomeFlowId" in patch ? patch.welcomeFlowId : effective.welcomeFlowId;
          if (nextMode === "flow") {
            if (!nextFlowId) {
              throw new DbServiceError(400, "invalid_settings", t("settingsInvalid", { detail: "welcome_flow_id" }));
            }
          }
          if ("welcomeFlowId" in patch && patch.welcomeFlowId) {
            const [flow] = await ctx.db
              .select()
              .from(flows)
              .where(
                and(
                  eq(flows.id, patch.welcomeFlowId),
                  eq(flows.accountId, ctx.accountId),
                ),
              )
              .limit(1);
            if (!flow || !runsOnNumber(serializeFlow(flow), params.id)) {
              throw new DbServiceError(400, "invalid_settings", t("settingsInvalid", { detail: "welcome_flow_id" }));
            }
          }

          if (Object.keys(configPatch).length > 0) {
            await ctx.db
              .update(whatsappConfig)
              .set({ ...configPatch, updatedAt: sql`NOW()` as unknown as Date })
              .where(
                and(
                  eq(whatsappConfig.id, params.id),
                  eq(whatsappConfig.accountId, ctx.accountId),
                ),
              );
          }
          if (wantsDefault && !cfg.isDefault) {
            await setDefaultWhatsappConfig(ctx.db, ctx.accountId, params.id);
          }
          await ctx.db
            .insert(whatsappNumberSettings)
            .values({
              whatsappConfigId: params.id,
              accountId: ctx.accountId,
              ...patch,
            })
            .onConflictDoUpdate({
              target: whatsappNumberSettings.whatsappConfigId,
              set: { ...patch, updatedAt: sql`NOW()` as unknown as Date },
            });

          const fresh = await loadConfig(ctx, params.id);
          const settings = await loadNumberSettings(ctx.db, params.id);
          return Response.json({
            number: serializeIdentity(fresh ?? cfg),
            settings: serializeNumberSettings(settings),
          });
        } catch (err) {
          return toErrorResponse(err);
        }
      },
    },
  },
});
