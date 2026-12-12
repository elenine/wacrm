import { and, asc, eq } from "drizzle-orm";
import { createFileRoute } from "@tanstack/react-router";
import { automations, automationSteps } from "@/db/schema";
import { isUuid } from "@/lib/api/v1/pagination";
import { requireRole, toErrorResponse } from "@/lib/auth/account";
import { loadNumberAccess } from "@/lib/auth/number-access";
import { assertCanEditRunsOn, canViewRunsOn } from "@/lib/numbers/runs-on";
import { serializeAutomation } from "@/db/serializers";
import { getT } from "@/lib/i18n/translate";

const t = getT("Api");

export const Route = createFileRoute("/api/automations/$id/duplicate")({
  server: {
    handlers: {
      POST: async ({ request, params }) => {
        try {
          const ctx = await requireRole(request, "agent");
          const { db, accountId, userId } = ctx;
          const { id } = params;
          if (!isUuid(id)) {
            return Response.json(
              { error: t("common.notFound") },
              { status: 404 },
            );
          }

          const [original] = await db
            .select()
            .from(automations)
            .where(
              and(
                eq(automations.id, id),
                eq(automations.accountId, accountId),
              ),
            )
            .limit(1);

          const access = await loadNumberAccess(ctx);
          if (!original || !canViewRunsOn(access, serializeAutomation(original))) {
            return Response.json(
              { error: t("common.notFound") },
              { status: 404 },
            );
          }
          // A copy runs on the same numbers, so it needs the same rights.
          assertCanEditRunsOn(access, serializeAutomation(original));

          const copy = await db.transaction(async (tx) => {
            const [created] = await tx
              .insert(automations)
              .values({
                accountId,
                userId,
                name: t("automations.copyName", { name: original.name }),
                description: original.description,
                triggerType: original.triggerType,
                triggerConfig: original.triggerConfig,
                appliesToAllNumbers: original.appliesToAllNumbers,
                whatsappConfigIds: original.whatsappConfigIds,
                isActive: false,
              })
              .returning();

            if (!created) return null;

            const steps = await tx
              .select({
                id: automationSteps.id,
                parentStepId: automationSteps.parentStepId,
                branch: automationSteps.branch,
                stepType: automationSteps.stepType,
                stepConfig: automationSteps.stepConfig,
                position: automationSteps.position,
              })
              .from(automationSteps)
              .where(eq(automationSteps.automationId, id))
              .orderBy(asc(automationSteps.position));

            if (steps.length > 0) {
              const idMap = new Map<string, string>();
              for (const row of steps) {
                idMap.set(row.id, crypto.randomUUID());
              }

              await tx.insert(automationSteps).values(
                steps.map((row) => ({
                  id: idMap.get(row.id)!,
                  automationId: created.id,
                  parentStepId: row.parentStepId
                    ? (idMap.get(row.parentStepId) ?? null)
                    : null,
                  branch: row.branch,
                  stepType: row.stepType,
                  stepConfig: row.stepConfig,
                  position: row.position,
                })),
              );
            }

            return created;
          });

          if (!copy) {
            return Response.json(
              { error: t("automations.copyFailed") },
              { status: 500 },
            );
          }

          return Response.json(
            { automation: serializeAutomation(copy) },
            { status: 201 },
          );
        } catch (err) {
          return toErrorResponse(err);
        }
      },
    },
  },
});
