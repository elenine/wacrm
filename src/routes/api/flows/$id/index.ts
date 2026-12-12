import { and, asc, eq } from "drizzle-orm";
import { createFileRoute } from "@tanstack/react-router";
import type { Db } from "@/db";
import { flowNodes, flows } from "@/db/schema";
import { serializeFlow, serializeFlowNode } from "@/db/serializers";
import { DbServiceError } from "@/db/services/errors";
import { replaceFlowGraph, type FlowUpdateInput } from "@/db/services/flows";
import { isUuid } from "@/lib/api/v1/pagination";
import {
  getCurrentAccount,
  requireRole,
  toErrorResponse,
} from "@/lib/auth/account";
import { MAX_FLOW_TIMEOUT_HOURS } from "@/lib/flows/types";
import { validateFlowForActivation } from "@/lib/flows/validate";
import { loadNumberAccess } from "@/lib/auth/number-access";
import {
  assertCanEditRunsOn,
  canViewRunsOn,
  validateRunsOn,
} from "@/lib/numbers/runs-on";
import { getT } from "@/lib/i18n/translate";

const t = getT("Api");

interface PutBody {
  name?: string;
  description?: string | null;
  trigger_type?: "keyword" | "first_inbound_message" | "manual";
  trigger_config?: Record<string, unknown>;
  entry_node_id?: string | null;
  fallback_policy?: Record<string, unknown>;
  applies_to_all_numbers?: unknown;
  whatsapp_config_ids?: unknown;
  nodes?: Array<{
    node_key: string;
    node_type: string;
    config: Record<string, unknown>;
    position_x?: number;
    position_y?: number;
  }>;
}

function isValidFallbackPolicy(policy: unknown): boolean {
  if (policy === undefined) return true;
  if (!policy || typeof policy !== "object" || Array.isArray(policy)) {
    return false;
  }
  const hours = (policy as { on_timeout_hours?: unknown }).on_timeout_hours;
  if (hours === undefined) return true;
  return (
    typeof hours === "number" &&
    Number.isFinite(hours) &&
    hours > 0 &&
    hours <= MAX_FLOW_TIMEOUT_HOURS
  );
}

async function validateIfActive(
  db: Db,
  accountId: string,
  flowId: string,
  body: PutBody,
): Promise<ReturnType<typeof validateFlowForActivation> | null> {
  const [current] = await db
    .select({
      name: flows.name,
      status: flows.status,
      triggerType: flows.triggerType,
      triggerConfig: flows.triggerConfig,
      entryNodeId: flows.entryNodeId,
    })
    .from(flows)
    .where(and(eq(flows.id, flowId), eq(flows.accountId, accountId)))
    .limit(1);

  if (!current || current.status !== "active") return null;

  const nodes =
    body.nodes ??
    (await db
      .select({
        node_key: flowNodes.nodeKey,
        node_type: flowNodes.nodeType,
        config: flowNodes.config,
      })
      .from(flowNodes)
      .where(eq(flowNodes.flowId, flowId)));

  const issues = validateFlowForActivation(
    {
      name: body.name !== undefined ? body.name.trim() : current.name,
      trigger_type: (body.trigger_type ?? current.triggerType) as
        | "keyword"
        | "first_inbound_message"
        | "manual",
      trigger_config:
        body.trigger_config ??
        (current.triggerConfig as Record<string, unknown>) ??
        {},
      entry_node_id:
        body.entry_node_id !== undefined
          ? body.entry_node_id
          : current.entryNodeId,
    },
    nodes.map((n) => ({
      node_key: n.node_key,
      node_type: n.node_type,
      config: (n.config as Record<string, unknown>) ?? {},
    })),
  );
  return issues.some((i) => i.severity === "error") ? issues : null;
}

export const Route = createFileRoute("/api/flows/$id/")({
  server: {
    handlers: {
      GET: async ({ request, params }) => {
        try {
          const ctx = await getCurrentAccount(request);
          const { db, accountId } = ctx;
          const { id } = params;
          if (!isUuid(id)) {
            return Response.json(
              { error: t("common.notFound") },
              { status: 404 },
            );
          }

          const [flow] = await db
            .select()
            .from(flows)
            .where(and(eq(flows.id, id), eq(flows.accountId, accountId)))
            .limit(1);

          const getAccess = await loadNumberAccess(ctx);
          if (!flow || !canViewRunsOn(getAccess, serializeFlow(flow))) {
            return Response.json(
              { error: t("common.notFound") },
              { status: 404 },
            );
          }

          const nodes = await db
            .select()
            .from(flowNodes)
            .where(eq(flowNodes.flowId, id))
            .orderBy(asc(flowNodes.createdAt));

          return Response.json({
            flow: serializeFlow(flow),
            nodes: nodes.map(serializeFlowNode),
          });
        } catch (err) {
          return toErrorResponse(err);
        }
      },

      PUT: async ({ request, params }) => {
        try {
          const putCtx = await requireRole(request, "agent");
          const { db, accountId } = putCtx;
          const { id } = params;
          if (!isUuid(id)) {
            return Response.json(
              { error: t("common.notFound") },
              { status: 404 },
            );
          }

          const [owned] = await db
            .select()
            .from(flows)
            .where(and(eq(flows.id, id), eq(flows.accountId, accountId)))
            .limit(1);

          const putAccess = await loadNumberAccess(putCtx);
          if (!owned || !canViewRunsOn(putAccess, serializeFlow(owned))) {
            return Response.json(
              { error: t("common.notFound") },
              { status: 404 },
            );
          }

          // Editing needs manager on every number the flow runs on.
          assertCanEditRunsOn(putAccess, serializeFlow(owned));

          const body = (await request.json().catch(() => null)) as PutBody | null;
          if (!body || typeof body !== "object") {
            return Response.json(
              { error: t("common.invalidJson") },
              { status: 400 },
            );
          }
          if (body.name !== undefined && !body.name.trim()) {
            return Response.json(
              { error: t("flows.nameEmpty") },
              { status: 400 },
            );
          }
          if (!isValidFallbackPolicy(body.fallback_policy)) {
            return Response.json(
              {
                error: t("flows.timeoutHoursInvalid", {
                  max: MAX_FLOW_TIMEOUT_HOURS,
                }),
              },
              { status: 400 },
            );
          }

          const activeBlockers = await validateIfActive(db, accountId, id, body);
          if (activeBlockers) {
            return Response.json(
              { error: t("flows.cannotSaveActive"), issues: activeBlockers },
              { status: 422 },
            );
          }

          const flowUpdate: FlowUpdateInput = {};
          if (
            body.applies_to_all_numbers !== undefined ||
            body.whatsapp_config_ids !== undefined
          ) {
            const runsOn = validateRunsOn(putAccess, body);
            flowUpdate.applies_to_all_numbers = runsOn.appliesToAllNumbers;
            flowUpdate.whatsapp_config_ids = runsOn.whatsappConfigIds;
          }
          if (body.name !== undefined) flowUpdate.name = body.name.trim();
          if (body.description !== undefined) {
            flowUpdate.description = body.description;
          }
          if (body.trigger_type !== undefined) {
            flowUpdate.trigger_type = body.trigger_type;
          }
          if (body.trigger_config !== undefined) {
            flowUpdate.trigger_config = body.trigger_config;
          }
          if (body.entry_node_id !== undefined) {
            flowUpdate.entry_node_id = body.entry_node_id;
          }
          if (body.fallback_policy !== undefined) {
            flowUpdate.fallback_policy = body.fallback_policy;
          }

          if (body.nodes !== undefined) {
            try {
              await replaceFlowGraph(
                db,
                accountId,
                id,
                body.nodes.map((n) => ({
                  node_key: n.node_key,
                  node_type: n.node_type,
                  config: n.config,
                  position_x: n.position_x ?? 0,
                  position_y: n.position_y ?? 0,
                })),
                flowUpdate,
              );
            } catch (err) {
              if (err instanceof DbServiceError && err.status === 404) {
                return Response.json(
                  { error: t("common.notFound") },
                  { status: 404 },
                );
              }
              throw err;
            }
          } else {
            const patch: Partial<typeof flows.$inferInsert> = {
              updatedAt: new Date(),
            };
            if (flowUpdate.name !== undefined) patch.name = flowUpdate.name;
            if ("description" in flowUpdate) {
              patch.description = flowUpdate.description ?? null;
            }
            if (flowUpdate.trigger_type !== undefined) {
              patch.triggerType = flowUpdate.trigger_type;
            }
            if (flowUpdate.trigger_config !== undefined) {
              patch.triggerConfig = flowUpdate.trigger_config;
            }
            if ("entry_node_id" in flowUpdate) {
              patch.entryNodeId = flowUpdate.entry_node_id ?? null;
            }
            if (flowUpdate.fallback_policy !== undefined) {
              patch.fallbackPolicy = flowUpdate.fallback_policy;
            }
            if (flowUpdate.applies_to_all_numbers !== undefined) {
              patch.appliesToAllNumbers = flowUpdate.applies_to_all_numbers;
            }
            if (flowUpdate.whatsapp_config_ids !== undefined) {
              patch.whatsappConfigIds = flowUpdate.whatsapp_config_ids;
            }

            await db
              .update(flows)
              .set(patch)
              .where(and(eq(flows.id, id), eq(flows.accountId, accountId)));
          }

          const [[flow], nodes] = await Promise.all([
            db
              .select()
              .from(flows)
              .where(and(eq(flows.id, id), eq(flows.accountId, accountId)))
              .limit(1),
            db
              .select()
              .from(flowNodes)
              .where(eq(flowNodes.flowId, id))
              .orderBy(asc(flowNodes.createdAt)),
          ]);

          return Response.json({
            flow: flow ? serializeFlow(flow) : null,
            nodes: nodes.map(serializeFlowNode),
          });
        } catch (err) {
          return toErrorResponse(err);
        }
      },

      DELETE: async ({ request, params }) => {
        try {
          const delCtx = await requireRole(request, "agent");
          const { db, accountId } = delCtx;
          const { id } = params;
          if (!isUuid(id)) {
            return Response.json(
              { error: t("common.notFound") },
              { status: 404 },
            );
          }

          const [target] = await db
            .select()
            .from(flows)
            .where(and(eq(flows.id, id), eq(flows.accountId, accountId)))
            .limit(1);
          const delAccess = await loadNumberAccess(delCtx);
          if (!target || !canViewRunsOn(delAccess, serializeFlow(target))) {
            return Response.json(
              { error: t("common.notFound") },
              { status: 404 },
            );
          }
          assertCanEditRunsOn(delAccess, serializeFlow(target));

          const deleted = await db
            .delete(flows)
            .where(and(eq(flows.id, id), eq(flows.accountId, accountId)))
            .returning({ id: flows.id });

          if (deleted.length === 0) {
            return Response.json(
              { error: t("common.notFound") },
              { status: 404 },
            );
          }
          return Response.json({ ok: true });
        } catch (err) {
          return toErrorResponse(err);
        }
      },
    },
  },
});
