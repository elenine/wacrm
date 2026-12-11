import { and, eq } from "drizzle-orm";
import { createFileRoute } from "@tanstack/react-router";
import { flowNodes, flowRuns, flows } from "@/db/schema";
import { serializeFlow } from "@/db/serializers";
import { isUuid } from "@/lib/api/v1/pagination";
import { requireRole, toErrorResponse } from "@/lib/auth/account";
import { validateFlowForActivation } from "@/lib/flows/validate";
import { getT } from "@/lib/i18n/translate";

const t = getT("Api");

export const Route = createFileRoute("/api/flows/$id/activate")({
  server: {
    handlers: {
      POST: async ({ request, params }) => {
        try {
          const { db, accountId } = await requireRole(request, "agent");
          const { id } = params;
          if (!isUuid(id)) {
            return Response.json(
              { error: t("common.notFound") },
              { status: 404 },
            );
          }

          const body = (await request.json().catch(() => null)) as {
            status?: "draft" | "active" | "archived";
          } | null;
          const status = body?.status;
          if (!status || !["draft", "active", "archived"].includes(status)) {
            return Response.json(
              { error: t("flows.statusInvalid") },
              { status: 400 },
            );
          }

          const [existing] = await db
            .select({
              id: flows.id,
              name: flows.name,
              triggerType: flows.triggerType,
              triggerConfig: flows.triggerConfig,
              entryNodeId: flows.entryNodeId,
            })
            .from(flows)
            .where(and(eq(flows.id, id), eq(flows.accountId, accountId)))
            .limit(1);

          if (!existing) {
            return Response.json(
              { error: t("common.notFound") },
              { status: 404 },
            );
          }

          if (status === "active") {
            const nodes = await db
              .select({
                node_key: flowNodes.nodeKey,
                node_type: flowNodes.nodeType,
                config: flowNodes.config,
              })
              .from(flowNodes)
              .where(eq(flowNodes.flowId, id));

            const issues = validateFlowForActivation(
              {
                name: existing.name,
                trigger_type: existing.triggerType as
                  | "keyword"
                  | "first_inbound_message"
                  | "manual",
                trigger_config:
                  (existing.triggerConfig as Record<string, unknown>) ?? {},
                entry_node_id: existing.entryNodeId,
              },
              nodes.map((n) => ({
                node_key: n.node_key,
                node_type: n.node_type,
                config: (n.config as Record<string, unknown>) ?? {},
              })),
            );
            const blockers = issues.filter((i) => i.severity === "error");
            if (blockers.length > 0) {
              return Response.json(
                { error: t("flows.cannotActivate"), issues },
                { status: 422 },
              );
            }
          }

          const now = new Date();
          const [updated] = await db
            .update(flows)
            .set({ status, updatedAt: now })
            .where(and(eq(flows.id, id), eq(flows.accountId, accountId)))
            .returning();

          if (status !== "active") {
            try {
              await db
                .update(flowRuns)
                .set({
                  status: "cancelled",
                  endedAt: now,
                  endReason: `flow_${status}`,
                })
                .where(
                  and(eq(flowRuns.flowId, id), eq(flowRuns.status, "active")),
                );
            } catch (runsErr) {
              console.error(
                "[flows] cancel active runs failed:",
                runsErr instanceof Error ? runsErr.message : runsErr,
              );
            }
          }

          return Response.json({
            flow: updated ? serializeFlow(updated) : null,
          });
        } catch (err) {
          return toErrorResponse(err);
        }
      },
    },
  },
});
