import { useMemo } from "react";
import { createFileRoute } from "@tanstack/react-router";
import { useAuth } from "@/hooks/use-auth";
import { useNumberScope } from "@/hooks/use-number-scope";
import { ScopeGate } from "@/components/numbers/scope-gate";
import { defaultRunsOnForScope } from "@/components/numbers/runs-on-picker";

import {
  AutomationBuilder,
  type BuilderInitial,
  type BuilderStep,
} from "@/components/automations/automation-builder";
import { AUTOMATION_TEMPLATES, type TemplateSlug } from "@/lib/automations/templates";
import { browserTimeZone, withConditionTimezone } from "@/lib/automations/time-of-day";
import { getT } from "@/lib/i18n/translate";
import type { AutomationStepType, AutomationTriggerType } from "@/types";

const tSidebar = getT("Sidebar");

export const Route = createFileRoute("/_dashboard/automations/new")({
  validateSearch: (search: Record<string, unknown>): { template?: string } => ({
    template: typeof search.template === "string" ? search.template : undefined,
  }),
  head: () => ({
    meta: [{ title: `${tSidebar("automations")} | wacrm` }],
  }),
  component: NewAutomationPage,
});

function NewAutomationPage() {
  const { template: rawTemplate } = Route.useSearch();
  const { isWorkspaceAdmin, numbers } = useAuth();
  const { selectedNumber } = useNumberScope();
  const template =
    rawTemplate && rawTemplate in AUTOMATION_TEMPLATES
      ? (rawTemplate as TemplateSlug)
      : null;

  const initial: BuilderInitial = useMemo(() => {
    const runsOn = defaultRunsOnForScope(
      isWorkspaceAdmin,
      selectedNumber?.id,
      numbers,
    );
    if (template && AUTOMATION_TEMPLATES[template]) {
      const tpl = AUTOMATION_TEMPLATES[template];
      const steps = expandFromSeeds(
        tpl.steps.map((seed, idx) => ({
          index: idx,
          step_type: seed.step_type,
          step_config: withConditionTimezone(
            seed.step_config as Record<string, unknown>,
            browserTimeZone(),
          ),
          branch: seed.branch ?? null,
          parent_index: seed.parent_index ?? null,
        })),
      );
      return {
        name: tpl.name,
        description: tpl.description,
        trigger_type: tpl.trigger_type,
        trigger_config: tpl.trigger_config as Record<string, unknown>,
        is_active: false,
        ...runsOn,
        steps,
      };
    }
    return {
      name: "",
      description: "",
      trigger_type: "new_message_received" as AutomationTriggerType,
      trigger_config: {},
      is_active: false,
      ...runsOn,
      steps: [],
    };
  }, [template, isWorkspaceAdmin, selectedNumber?.id, numbers]);

  return (
    <ScopeGate>
      <AutomationBuilder initial={initial} />
    </ScopeGate>
  );
}

interface SeedRow {
  index: number;
  step_type: AutomationStepType;
  step_config: Record<string, unknown>;
  branch: "yes" | "no" | null;
  parent_index: number | null;
}

function uid(): string {
  return (
    "c_" +
    (typeof crypto !== "undefined" && "randomUUID" in crypto
      ? crypto.randomUUID()
      : Math.random().toString(36).slice(2) + Date.now().toString(36))
  );
}

/** Template seeds are flat with parent_index references. Expand into the
 *  builder's nested tree, preserving order within each scope. */
function expandFromSeeds(rows: SeedRow[]): BuilderStep[] {
  const nodes: BuilderStep[] = rows.map((r) => ({
    cid: uid(),
    step_type: r.step_type,
    step_config: r.step_config,
    branches:
      r.step_type === "condition" ? { yes: [], no: [] } : undefined,
  }));
  const roots: BuilderStep[] = [];
  rows.forEach((r, i) => {
    if (r.parent_index == null) {
      roots.push(nodes[i]);
      return;
    }
    const parent = nodes[r.parent_index];
    if (!parent.branches) parent.branches = { yes: [], no: [] };
    parent.branches[r.branch ?? "yes"].push(nodes[i]);
  });
  return roots;
}
