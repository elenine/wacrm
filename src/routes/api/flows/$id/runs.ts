import { and, asc, desc, eq, inArray } from "drizzle-orm";
import { createFileRoute } from "@tanstack/react-router";
import {
  contacts,
  conversations,
  flowRunEvents,
  flowRuns,
  flows,
} from "@/db/schema";
import { isUuid } from "@/lib/api/v1/pagination";
import { getCurrentAccount, toErrorResponse } from "@/lib/auth/account";
import {
  configFilterSql,
  loadNumberAccess,
  resolveScope,
} from "@/lib/auth/number-access";
import { canViewRunsOn } from "@/lib/numbers/runs-on";
import { getT } from "@/lib/i18n/translate";

const t = getT("Api");

export const Route = createFileRoute("/api/flows/$id/runs")({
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
            .select({
              id: flows.id,
              name: flows.name,
              appliesToAllNumbers: flows.appliesToAllNumbers,
              whatsappConfigIds: flows.whatsappConfigIds,
            })
            .from(flows)
            .where(and(eq(flows.id, id), eq(flows.accountId, accountId)))
            .limit(1);

          const access = await loadNumberAccess(ctx);
          if (
            !flow ||
            !canViewRunsOn(access, {
              applies_to_all_numbers: flow.appliesToAllNumbers,
              whatsapp_config_ids: flow.whatsappConfigIds,
            })
          ) {
            return Response.json(
              { error: t("common.notFound") },
              { status: 404 },
            );
          }

          const runRows = await db
            .select({
              id: flowRuns.id,
              status: flowRuns.status,
              currentNodeKey: flowRuns.currentNodeKey,
              startedAt: flowRuns.startedAt,
              lastAdvancedAt: flowRuns.lastAdvancedAt,
              endedAt: flowRuns.endedAt,
              endReason: flowRuns.endReason,
              vars: flowRuns.vars,
              repromptCount: flowRuns.repromptCount,
              contactId: contacts.id,
              contactName: contacts.name,
              contactPhone: contacts.phone,
            })
            .from(flowRuns)
            .leftJoin(contacts, eq(contacts.id, flowRuns.contactId))
            .leftJoin(
              conversations,
              eq(conversations.id, flowRuns.conversationId),
            )
            .where(
              and(
                eq(flowRuns.flowId, id),
                eq(flowRuns.accountId, accountId),
                // Only runs on conversations of numbers the caller can see.
                configFilterSql(
                  conversations.whatsappConfigId,
                  access,
                  resolveScope(access, null),
                ),
              ),
            )
            .orderBy(desc(flowRuns.startedAt))
            .limit(50);

          const runs = runRows.map((r) => ({
            id: r.id,
            status: r.status,
            current_node_key: r.currentNodeKey ?? null,
            started_at: r.startedAt.toISOString(),
            last_advanced_at: r.lastAdvancedAt.toISOString(),
            ended_at: r.endedAt?.toISOString() ?? null,
            end_reason: r.endReason ?? null,
            vars: r.vars,
            reprompt_count: r.repromptCount,
            contact: r.contactId
              ? {
                  id: r.contactId,
                  name: r.contactName ?? null,
                  phone: r.contactPhone ?? "",
                }
              : null,
          }));

          const runIds = runs.map((r) => r.id);
          let events: Array<{
            flow_run_id: string;
            event_type: string;
            node_key: string | null;
            payload: Record<string, unknown>;
            created_at: string;
          }> = [];

          if (runIds.length > 0) {
            try {
              const evs = await db
                .select({
                  flowRunId: flowRunEvents.flowRunId,
                  eventType: flowRunEvents.eventType,
                  nodeKey: flowRunEvents.nodeKey,
                  payload: flowRunEvents.payload,
                  createdAt: flowRunEvents.createdAt,
                })
                .from(flowRunEvents)
                .where(inArray(flowRunEvents.flowRunId, runIds))
                .orderBy(asc(flowRunEvents.createdAt));

              events = evs.map((e) => ({
                flow_run_id: e.flowRunId,
                event_type: e.eventType,
                node_key: e.nodeKey ?? null,
                payload: (e.payload as Record<string, unknown>) ?? {},
                created_at: e.createdAt.toISOString(),
              }));
            } catch (evsErr) {
              console.error(
                "[flows-runs] events fetch failed:",
                evsErr instanceof Error ? evsErr.message : evsErr,
              );
            }
          }

          return Response.json({
            flow,
            runs,
            events,
          });
        } catch (err) {
          return toErrorResponse(err);
        }
      },
    },
  },
});
