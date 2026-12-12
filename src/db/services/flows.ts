import { and, eq, isNull, notInArray, or, sql } from "drizzle-orm";
import type { Db } from "@/db";
import { flowNodes, flowRuns, flows } from "@/db/schema";
import { DbServiceError } from "./errors";

export interface FlowNodeInput {
  node_key: string;
  node_type: string;
  config: Record<string, unknown>;
  position_x: number;
  position_y: number;
}

export interface FlowUpdateInput {
  name?: string;
  description?: string | null;
  trigger_type?: string;
  trigger_config?: Record<string, unknown>;
  entry_node_id?: string | null;
  fallback_policy?: Record<string, unknown>;
  applies_to_all_numbers?: boolean;
  whatsapp_config_ids?: string[];
}

/**
 * Atomically replaces a flow's graph (`flow_nodes`), cancels any active
 * `flow_runs` whose `current_node_key` was removed, and updates `flows`
 * metadata — replacing `replace_flow_graph` / `replace_flow_nodes` RPCs.
 */
export async function replaceFlowGraph(
  db: Db,
  accountId: string,
  flowId: string,
  nodes: FlowNodeInput[],
  flowUpdate: FlowUpdateInput,
): Promise<number> {
  return db.transaction(async (tx) => {
    const [existingFlow] = await tx
      .select({ id: flows.id })
      .from(flows)
      .where(and(eq(flows.id, flowId), eq(flows.accountId, accountId)))
      .for("update");

    if (!existingFlow) {
      throw new DbServiceError(404, "not_found", "Flow not found");
    }

    await tx.delete(flowNodes).where(eq(flowNodes.flowId, flowId));

    if (nodes.length > 0) {
      await tx.insert(flowNodes).values(
        nodes.map((n) => ({
          flowId,
          nodeKey: n.node_key,
          nodeType: n.node_type,
          config: n.config ?? {},
          positionX: n.position_x ?? 0,
          positionY: n.position_y ?? 0,
        })),
      );
    }

    const survivingKeys = nodes.map((n) => n.node_key);
    const now = new Date();

    const cancelled =
      survivingKeys.length > 0
        ? await tx
            .update(flowRuns)
            .set({
              status: "cancelled",
              endedAt: now,
              endReason: "current_node_removed",
            })
            .where(
              and(
                eq(flowRuns.flowId, flowId),
                eq(flowRuns.status, "active"),
                or(
                  isNull(flowRuns.currentNodeKey),
                  notInArray(flowRuns.currentNodeKey, survivingKeys),
                ),
              ),
            )
            .returning({ id: flowRuns.id })
        : await tx
            .update(flowRuns)
            .set({
              status: "cancelled",
              endedAt: now,
              endReason: "current_node_removed",
            })
            .where(and(eq(flowRuns.flowId, flowId), eq(flowRuns.status, "active")))
            .returning({ id: flowRuns.id });

    const patch: Partial<typeof flows.$inferInsert> = {
      updatedAt: now,
    };
    if ("name" in flowUpdate && flowUpdate.name !== undefined) {
      patch.name = flowUpdate.name;
    }
    if ("description" in flowUpdate) {
      patch.description = flowUpdate.description ?? null;
    }
    if ("trigger_type" in flowUpdate && flowUpdate.trigger_type !== undefined) {
      patch.triggerType = flowUpdate.trigger_type;
    }
    if (
      "trigger_config" in flowUpdate &&
      flowUpdate.trigger_config !== undefined
    ) {
      patch.triggerConfig = flowUpdate.trigger_config;
    }
    if ("entry_node_id" in flowUpdate) {
      patch.entryNodeId = flowUpdate.entry_node_id ?? null;
    }
    if (
      "fallback_policy" in flowUpdate &&
      flowUpdate.fallback_policy !== undefined
    ) {
      patch.fallbackPolicy = flowUpdate.fallback_policy;
    }

    if (flowUpdate.applies_to_all_numbers !== undefined) {
      patch.appliesToAllNumbers = flowUpdate.applies_to_all_numbers;
    }
    if (flowUpdate.whatsapp_config_ids !== undefined) {
      patch.whatsappConfigIds = flowUpdate.whatsapp_config_ids;
    }

    await tx
      .update(flows)
      .set(patch)
      .where(and(eq(flows.id, flowId), eq(flows.accountId, accountId)));

    return cancelled.length;
  });
}

export interface TimedOutFlowRunRow {
  id: string;
  last_advanced_at: string;
  fallback_policy: unknown;
}

export async function listTimedOutFlowRuns(
  db: Db,
  now: Date,
  limit: number,
): Promise<TimedOutFlowRunRow[]> {
  const safeLimit = Math.max(0, Math.floor(limit));
  const result = await db.execute<{
    id: string;
    last_advanced_at: string;
    fallback_policy: unknown;
  }>(sql`
    SELECT r.id,
           r.last_advanced_at::text AS last_advanced_at,
           f.fallback_policy
    FROM flow_runs r
    LEFT JOIN flows f ON f.id = r.flow_id
    WHERE r.status = 'active'
      AND r.last_advanced_at <= ${now.toISOString()}::timestamptz - make_interval(secs => 3600 * (
        CASE
          WHEN jsonb_typeof(f.fallback_policy->'on_timeout_hours') = 'number'
            AND (f.fallback_policy->>'on_timeout_hours')::NUMERIC > 0
          THEN LEAST((f.fallback_policy->>'on_timeout_hours')::NUMERIC, 87600)
          ELSE 24
        END
      )::DOUBLE PRECISION)
    ORDER BY r.last_advanced_at, r.id
    LIMIT ${safeLimit}
  `);

  return result.rows;
}

export async function incrementFlowExecutionCount(
  db: Db,
  flowId: string,
): Promise<void> {
  await db
    .update(flows)
    .set({
      executionCount: sql`${flows.executionCount} + 1`,
      lastExecutedAt: sql`NOW()`,
    })
    .where(eq(flows.id, flowId));
}
