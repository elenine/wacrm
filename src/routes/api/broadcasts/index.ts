import { createFileRoute } from "@tanstack/react-router";
import { and, desc, eq } from "drizzle-orm";
import { broadcasts, whatsappConfig } from "@/db/schema";
import { serializeBroadcast } from "@/db/serializers";
import { isUuid } from "@/lib/api/v1/pagination";
import { getCurrentAccount, requireRole, toErrorResponse } from "@/lib/auth/account";
import {
  configFilterSql,
  loadNumberAccess,
  readRequestedScope,
  requireNumberRole,
  resolveScope,
} from "@/lib/auth/number-access";

export const Route = createFileRoute("/api/broadcasts/")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        try {
          const ctx = await getCurrentAccount(request);
          const access = await loadNumberAccess(ctx);
          const scope = resolveScope(access, readRequestedScope(request));
          const rows = await ctx.db
            .select()
            .from(broadcasts)
            .where(
              and(
                eq(broadcasts.accountId, ctx.accountId),
                configFilterSql(broadcasts.whatsappConfigId, access, scope),
              ),
            )
            .orderBy(desc(broadcasts.createdAt));

          return Response.json({
            broadcasts: rows.map(serializeBroadcast),
          });
        } catch (err) {
          return toErrorResponse(err);
        }
      },

      POST: async ({ request }) => {
        try {
          const ctx = await requireRole(request, "agent");
          const body = (await request.json().catch(() => null)) as {
            name?: unknown;
            template_name?: unknown;
            template_language?: unknown;
            template_variables?: unknown;
            audience_filter?: unknown;
            whatsapp_config_id?: unknown;
            scheduled_at?: unknown;
            status?: unknown;
            total_recipients?: unknown;
          } | null;

          const name = typeof body?.name === "string" ? body.name.trim() : "";
          const templateName =
            typeof body?.template_name === "string"
              ? body.template_name.trim()
              : "";
          const templateLanguage =
            typeof body?.template_language === "string" &&
            body.template_language.trim()
              ? body.template_language.trim()
              : "en_US";

          if (!name || !templateName) {
            return Response.json(
              { error: "name and template_name are required" },
              { status: 400 },
            );
          }

          let whatsappConfigId: string | null = null;
          if (
            typeof body?.whatsapp_config_id === "string" &&
            body.whatsapp_config_id.trim()
          ) {
            const candidate = body.whatsapp_config_id.trim();
            if (!isUuid(candidate)) {
              return Response.json(
                { error: "Invalid whatsapp_config_id" },
                { status: 400 },
              );
            }
            const [cfg] = await ctx.db
              .select({ id: whatsappConfig.id })
              .from(whatsappConfig)
              .where(
                and(
                  eq(whatsappConfig.id, candidate),
                  eq(whatsappConfig.accountId, ctx.accountId),
                ),
              )
              .limit(1);
            if (!cfg) {
              return Response.json(
                { error: "WhatsApp config not found" },
                { status: 404 },
              );
            }
            whatsappConfigId = cfg.id;
          }

          // Creating / sending needs "agent" on the number it goes out from
          // (no number chosen = the workspace default number).
          await requireNumberRole(ctx, whatsappConfigId, "agent");

          const allowedStatus =
            body?.status === "sending" ||
            body?.status === "scheduled" ||
            body?.status === "draft"
              ? body.status
              : "draft";

          const scheduledAt =
            typeof body?.scheduled_at === "string" && body.scheduled_at
              ? new Date(body.scheduled_at)
              : null;

          const totalRecipients =
            typeof body?.total_recipients === "number" &&
            Number.isFinite(body.total_recipients) &&
            body.total_recipients >= 0
              ? Math.floor(body.total_recipients)
              : 0;

          const [created] = await ctx.db
            .insert(broadcasts)
            .values({
              userId: ctx.userId,
              accountId: ctx.accountId,
              whatsappConfigId,
              name,
              templateName,
              templateLanguage,
              templateVariables: body?.template_variables ?? null,
              audienceFilter: body?.audience_filter ?? null,
              scheduledAt:
                scheduledAt && !Number.isNaN(scheduledAt.getTime())
                  ? scheduledAt
                  : null,
              status: allowedStatus,
              totalRecipients,
            })
            .returning();

          return Response.json(
            { broadcast: serializeBroadcast(created) },
            { status: 201 },
          );
        } catch (err) {
          return toErrorResponse(err);
        }
      },
    },
  },
});
