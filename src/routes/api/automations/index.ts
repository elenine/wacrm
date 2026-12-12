import { and, desc, eq } from "drizzle-orm";
import { createFileRoute } from "@tanstack/react-router";
import { automations, automationSteps } from "@/db/schema";
import { serializeAutomation } from "@/db/serializers";
import {
  getCurrentAccount,
  requireRole,
  toErrorResponse,
} from "@/lib/auth/account";
import { getTemplate } from "@/lib/automations/templates";
import {
  flattenSteps,
  type BuilderStepInput,
} from "@/lib/automations/steps-tree";
import {
  validateStepsForActivation,
  validateTriggerForActivation,
} from "@/lib/automations/validate";
import {
  allowedConfigIds,
  loadNumberAccess,
  readRequestedScope,
  resolveScope,
} from "@/lib/auth/number-access";
import { canEditRunsOn, validateRunsOn } from "@/lib/numbers/runs-on";
import { runsOnFilterSql } from "@/lib/numbers/runs-on-sql";
import { getT } from "@/lib/i18n/translate";

const t = getT("Api");

export const Route = createFileRoute("/api/automations/")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        try {
          const ctx = await getCurrentAccount(request);
          const access = await loadNumberAccess(ctx);
          const scope = resolveScope(access, readRequestedScope(request));
          const rows = await ctx.db
            .select()
            .from(automations)
            .where(
              and(
                eq(automations.accountId, ctx.accountId),
                runsOnFilterSql(
                  automations.appliesToAllNumbers,
                  automations.whatsappConfigIds,
                  access,
                  scope,
                ),
              ),
            )
            .orderBy(desc(automations.createdAt));

          return Response.json({
            automations: rows.map((r) => {
              const automation = serializeAutomation(r);
              return { ...automation, can_edit: canEditRunsOn(access, automation) };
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

          const runsOn = validateRunsOn(
            access,
            {
              applies_to_all_numbers: body.applies_to_all_numbers,
              whatsapp_config_ids: body.whatsapp_config_ids,
            },
            {
              fallbackIds: allowedConfigIds(access, "manager").filter((id) =>
                postScope.ids.includes(id),
              ),
            },
          );

          const {
            name,
            description,
            trigger_type,
            trigger_config,
            is_active,
            steps,
            template,
          } = body;

          let effectiveSteps = Array.isArray(steps)
            ? (steps as BuilderStepInput[])
            : undefined;
          let effectiveName = typeof name === "string" ? name : undefined;
          let effectiveDescription =
            typeof description === "string" ? description : null;
          let effectiveTriggerType =
            typeof trigger_type === "string" ? trigger_type : undefined;
          let effectiveTriggerConfig =
            trigger_config && typeof trigger_config === "object"
              ? (trigger_config as Record<string, unknown>)
              : undefined;

          if (
            typeof template === "string" &&
            (!effectiveSteps || effectiveSteps.length === 0)
          ) {
            const tpl = getTemplate(template);
            if (tpl) {
              effectiveName = effectiveName ?? tpl.name;
              effectiveDescription = effectiveDescription ?? tpl.description;
              effectiveTriggerType = effectiveTriggerType ?? tpl.trigger_type;
              effectiveTriggerConfig =
                effectiveTriggerConfig ??
                (tpl.trigger_config as unknown as Record<string, unknown>);
              effectiveSteps = tpl.steps as unknown as BuilderStepInput[];
            }
          }

          if (!effectiveName || !effectiveTriggerType) {
            return Response.json(
              { error: t("automations.nameTriggerRequired") },
              { status: 400 },
            );
          }

          if (is_active) {
            const issues = [
              ...validateTriggerForActivation(
                effectiveTriggerType,
                effectiveTriggerConfig ?? {},
              ),
              ...validateStepsForActivation(
                (effectiveSteps ?? []) as unknown as {
                  step_type: string;
                  step_config: Record<string, unknown>;
                }[],
              ),
            ];
            if (issues.length > 0) {
              return Response.json(
                { error: t("automations.invalidActivateConfig"), issues },
                { status: 400 },
              );
            }
          }

          const automation = await db.transaction(async (tx) => {
            const [created] = await tx
              .insert(automations)
              .values({
                userId,
                accountId,
                name: effectiveName!,
                description: effectiveDescription,
                triggerType: effectiveTriggerType!,
                triggerConfig: effectiveTriggerConfig ?? {},
                isActive: !!is_active,
                appliesToAllNumbers: runsOn.appliesToAllNumbers,
                whatsappConfigIds: runsOn.whatsappConfigIds,
              })
              .returning();

            if (!created) return null;

            if (effectiveSteps && effectiveSteps.length > 0) {
              const rows = flattenSteps(created.id, effectiveSteps);
              if (rows.length > 0) {
                await tx.insert(automationSteps).values(
                  rows.map((r) => ({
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
            }

            return created;
          });

          if (!automation) {
            return Response.json(
              { error: t("common.insertFailed") },
              { status: 500 },
            );
          }

          return Response.json(
            { automation: serializeAutomation(automation) },
            { status: 201 },
          );
        } catch (err) {
          return toErrorResponse(err);
        }
      },
    },
  },
});
