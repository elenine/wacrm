import { and, desc, eq } from "drizzle-orm";
import { createFileRoute } from "@tanstack/react-router";
import { flowNodes, flows } from "@/db/schema";
import { serializeFlow } from "@/db/serializers";
import {
  getCurrentAccount,
  requireRole,
  toErrorResponse,
} from "@/lib/auth/account";
import {
  allowedConfigIds,
  loadNumberAccess,
  readRequestedScope,
  resolveScope,
} from "@/lib/auth/number-access";
import { canEditRunsOn, validateRunsOn } from "@/lib/numbers/runs-on";
import { runsOnFilterSql } from "@/lib/numbers/runs-on-sql";
import { getFlowTemplate } from "@/lib/flows/templates";
import { getT } from "@/lib/i18n/translate";

const t = getT("Api");

export const Route = createFileRoute("/api/flows/")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        try {
          const ctx = await getCurrentAccount(request);
          const access = await loadNumberAccess(ctx);
          const scope = resolveScope(access, readRequestedScope(request));
          const rows = await ctx.db
            .select()
            .from(flows)
            .where(
              and(
                eq(flows.accountId, ctx.accountId),
                runsOnFilterSql(
                  flows.appliesToAllNumbers,
                  flows.whatsappConfigIds,
                  access,
                  scope,
                ),
              ),
            )
            .orderBy(desc(flows.createdAt));

          return Response.json({
            flows: rows.map((r) => {
              const flow = serializeFlow(r);
              return { ...flow, can_edit: canEditRunsOn(access, flow) };
            }),
          });
        } catch (err) {
          return toErrorResponse(err);
        }
      },

      POST: async ({ request }) => {
        try {
          const ctx = await requireRole(request, "agent");
          const { db, accountId, userId } = ctx;
          const access = await loadNumberAccess(ctx);
          const postScope = resolveScope(access, readRequestedScope(request));

          const body = (await request.json().catch(() => null)) as {
            name?: string;
            description?: string | null;
            trigger_type?: "keyword" | "first_inbound_message" | "manual";
            trigger_config?: Record<string, unknown>;
            template_slug?: string;
            applies_to_all_numbers?: unknown;
            whatsapp_config_ids?: unknown;
          } | null;

          if (!body || typeof body !== "object") {
            return Response.json(
              { error: t("common.invalidJson") },
              { status: 400 },
            );
          }

          // Who may create it, and on which numbers it runs.
          const runsOn = validateRunsOn(access, body, {
            fallbackIds: allowedConfigIds(access, "manager").filter((id) =>
              postScope.ids.includes(id),
            ),
          });

          if (body.template_slug) {
            const template = getFlowTemplate(body.template_slug);
            if (!template) {
              return Response.json(
                {
                  error: t("flows.unknownTemplate", {
                    slug: String(body.template_slug),
                  }),
                },
                { status: 400 },
              );
            }

            const flow = await db.transaction(async (tx) => {
              const [created] = await tx
                .insert(flows)
                .values({
                  userId,
                  accountId,
                  name: body.name?.trim() || template.name,
                  description: template.description,
                  status: "draft",
                  triggerType: template.trigger_type,
                  triggerConfig: template.trigger_config,
                  entryNodeId: template.entry_node_id,
                  appliesToAllNumbers: runsOn.appliesToAllNumbers,
                  whatsappConfigIds: runsOn.whatsappConfigIds,
                })
                .returning();

              if (!created) return null;

              if (template.nodes.length > 0) {
                await tx.insert(flowNodes).values(
                  template.nodes.map((n) => ({
                    flowId: created.id,
                    nodeKey: n.node_key,
                    nodeType: n.node_type,
                    config: n.config,
                  })),
                );
              }
              return created;
            });

            if (!flow) {
              return Response.json(
                { error: t("flows.insertFailed") },
                { status: 500 },
              );
            }

            return Response.json(
              { flow: serializeFlow(flow) },
              { status: 201 },
            );
          }

          if (!body.name?.trim()) {
            return Response.json(
              { error: t("flows.nameRequired") },
              { status: 400 },
            );
          }
          const triggerType = body.trigger_type ?? "keyword";

          const [data] = await db
            .insert(flows)
            .values({
              userId,
              accountId,
              name: body.name.trim(),
              description: body.description ?? null,
              status: "draft",
              triggerType,
              triggerConfig: body.trigger_config ?? {},
              appliesToAllNumbers: runsOn.appliesToAllNumbers,
              whatsappConfigIds: runsOn.whatsappConfigIds,
            })
            .returning();

          if (!data) {
            return Response.json(
              { error: t("common.insertFailed") },
              { status: 500 },
            );
          }

          return Response.json(
            { flow: serializeFlow(data) },
            { status: 201 },
          );
        } catch (err) {
          return toErrorResponse(err);
        }
      },
    },
  },
});
