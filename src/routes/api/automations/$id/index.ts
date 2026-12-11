import { and, asc, eq, inArray } from "drizzle-orm";
import { createFileRoute } from "@tanstack/react-router";
import type { Db } from "@/db";
import { automations, automationSteps } from "@/db/schema";
import { serializeAutomation } from "@/db/serializers";
import { isUuid } from "@/lib/api/v1/pagination";
import {
  getCurrentAccount,
  requireRole,
  toErrorResponse,
} from "@/lib/auth/account";
import {
  flattenSteps,
  type BuilderStepInput,
  type BuilderStepNode,
} from "@/lib/automations/steps-tree";
import {
  validateStepsForActivation,
  validateTriggerForActivation,
} from "@/lib/automations/validate";
import { getT } from "@/lib/i18n/translate";

const t = getT("Api");

async function loadStepsTreeDb(
  db: Db,
  automationId: string,
): Promise<BuilderStepNode[]> {
  const rows = await db
    .select()
    .from(automationSteps)
    .where(eq(automationSteps.automationId, automationId))
    .orderBy(asc(automationSteps.position));

  const byId = new Map<string, BuilderStepNode>();
  for (const row of rows) {
    byId.set(row.id, {
      id: row.id,
      step_type: row.stepType,
      step_config: (row.stepConfig as Record<string, unknown>) ?? {},
      branches: { yes: [], no: [] },
    });
  }

  const roots: BuilderStepNode[] = [];
  for (const row of rows) {
    const node = byId.get(row.id)!;
    if (row.parentStepId) {
      const parent = byId.get(row.parentStepId);
      if (parent) {
        const bucket = (row.branch ?? "yes") as "yes" | "no";
        parent.branches[bucket].push(node);
      }
    } else {
      roots.push(node);
    }
  }
  return roots;
}

async function replaceStepsDb(
  db: Db,
  automationId: string,
  input: BuilderStepInput[],
): Promise<void> {
  await db.transaction(async (tx) => {
    const existing = await tx
      .select({ id: automationSteps.id })
      .from(automationSteps)
      .where(eq(automationSteps.automationId, automationId));

    const existingIds = new Set(existing.map((r) => r.id));
    const rows = flattenSteps(automationId, input ?? []);
    const kept = rows.filter((r) => existingIds.has(r.id));
    const added = rows.filter((r) => !existingIds.has(r.id));

    if (added.length > 0) {
      await tx.insert(automationSteps).values(
        added.map((r) => ({
          id: r.id,
          automationId: r.automation_id,
          parentStepId: r.parent_step_id,
          branch: r.branch,
          stepType: r.step_type,
          stepConfig: r.step_config,
          position: r.position,
        })),
      );
    }

    for (const r of kept) {
      await tx
        .update(automationSteps)
        .set({
          parentStepId: r.parent_step_id,
          branch: r.branch,
          stepType: r.step_type,
          stepConfig: r.step_config,
          position: r.position,
        })
        .where(
          and(
            eq(automationSteps.id, r.id),
            eq(automationSteps.automationId, automationId),
          ),
        );
    }

    const keptIds = new Set(rows.map((r) => r.id));
    const removedIds = [...existingIds].filter((id) => !keptIds.has(id));
    if (removedIds.length > 0) {
      await tx
        .delete(automationSteps)
        .where(
          and(
            eq(automationSteps.automationId, automationId),
            inArray(automationSteps.id, removedIds),
          ),
        );
    }
  });
}

export const Route = createFileRoute("/api/automations/$id/")({
  server: {
    handlers: {
      GET: async ({ request, params }) => {
        try {
          const { db, accountId } = await getCurrentAccount(request);
          const { id } = params;
          if (!isUuid(id)) {
            return Response.json(
              { error: t("common.notFound") },
              { status: 404 },
            );
          }

          const [automation] = await db
            .select()
            .from(automations)
            .where(
              and(
                eq(automations.id, id),
                eq(automations.accountId, accountId),
              ),
            )
            .limit(1);

          if (!automation) {
            return Response.json(
              { error: t("common.notFound") },
              { status: 404 },
            );
          }

          const steps = await loadStepsTreeDb(db, id);
          return Response.json({
            automation: serializeAutomation(automation),
            steps,
          });
        } catch (err) {
          return toErrorResponse(err);
        }
      },

      PATCH: async ({ request, params }) => {
        try {
          const { db, accountId } = await requireRole(request, "agent");
          const { id } = params;
          if (!isUuid(id)) {
            return Response.json(
              { error: t("common.notFound") },
              { status: 404 },
            );
          }

          const body = (await request.json().catch(() => null)) as Record<
            string,
            unknown
          > | null;
          if (!body || typeof body !== "object") {
            return Response.json(
              { error: t("common.invalidJson") },
              { status: 400 },
            );
          }

          const [existing] = await db
            .select({
              id: automations.id,
              accountId: automations.accountId,
              isActive: automations.isActive,
              triggerType: automations.triggerType,
              triggerConfig: automations.triggerConfig,
            })
            .from(automations)
            .where(
              and(
                eq(automations.id, id),
                eq(automations.accountId, accountId),
              ),
            )
            .limit(1);

          if (!existing) {
            return Response.json(
              { error: t("common.notFound") },
              { status: 404 },
            );
          }

          const patch: Partial<typeof automations.$inferInsert> = {};
          if ("name" in body && typeof body.name === "string") {
            patch.name = body.name;
          }
          if ("description" in body) {
            patch.description =
              typeof body.description === "string" ? body.description : null;
          }
          if ("trigger_type" in body && typeof body.trigger_type === "string") {
            patch.triggerType = body.trigger_type;
          }
          if (
            "trigger_config" in body &&
            body.trigger_config &&
            typeof body.trigger_config === "object"
          ) {
            patch.triggerConfig = body.trigger_config as Record<string, unknown>;
          }
          if ("is_active" in body && typeof body.is_active === "boolean") {
            patch.isActive = body.is_active;
          }

          const willBeActive =
            typeof patch.isActive === "boolean"
              ? patch.isActive
              : existing.isActive;

          if (willBeActive) {
            const mergedTriggerType = patch.triggerType ?? existing.triggerType;
            const mergedTriggerConfig =
              patch.triggerConfig ?? existing.triggerConfig;
            const mergedSteps = Array.isArray(body.steps)
              ? (body.steps as {
                  step_type: string;
                  step_config: Record<string, unknown>;
                }[])
              : await loadStepsTreeDb(db, id);
            const issues = [
              ...validateTriggerForActivation(
                mergedTriggerType,
                mergedTriggerConfig,
              ),
              ...validateStepsForActivation(mergedSteps),
            ];
            if (issues.length > 0) {
              return Response.json(
                { error: t("automations.invalidActiveConfig"), issues },
                { status: 400 },
              );
            }
          }

          if (Object.keys(patch).length > 0) {
            patch.updatedAt = new Date();
            await db
              .update(automations)
              .set(patch)
              .where(
                and(
                  eq(automations.id, id),
                  eq(automations.accountId, accountId),
                ),
              );
          }

          if (Array.isArray(body.steps)) {
            await replaceStepsDb(db, id, body.steps as BuilderStepInput[]);
          }

          return Response.json({ ok: true });
        } catch (err) {
          return toErrorResponse(err);
        }
      },

      DELETE: async ({ request, params }) => {
        try {
          const { db, accountId } = await requireRole(request, "agent");
          const { id } = params;
          if (!isUuid(id)) {
            return Response.json(
              { error: t("common.notFound") },
              { status: 404 },
            );
          }

          const deleted = await db
            .delete(automations)
            .where(
              and(
                eq(automations.id, id),
                eq(automations.accountId, accountId),
              ),
            )
            .returning({ id: automations.id });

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
