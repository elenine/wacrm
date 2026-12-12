import { useEffect, useState } from "react";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { Loader2 } from "lucide-react";
import { useTranslations } from "use-intl";

import {
  AutomationBuilder,
  fromServerSteps,
  type BuilderInitial,
  type ServerStepNode,
} from "@/components/automations/automation-builder";
import { getT } from "@/lib/i18n/translate";
import type { AutomationTriggerType } from "@/types";

const tSidebar = getT("Sidebar");

export const Route = createFileRoute("/_dashboard/automations/$id/edit")({
  head: () => ({
    meta: [{ title: `${tSidebar("automations")} | wacrm` }],
  }),
  component: EditAutomationPage,
});

function EditAutomationPage() {
  const { id } = Route.useParams();
  const navigate = useNavigate();
  const t = useTranslations("Automations.edit");
  const [initial, setInitial] = useState<BuilderInitial | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    async function load() {
      const res = await fetch(`/api/automations/${id}`);
      if (!res.ok) {
        if (!cancelled) setError(t("loadError", { status: res.status }));
        return;
      }
      const body = (await res.json()) as {
        automation: {
          id: string;
          name?: string | null;
          description?: string | null;
          trigger_type: AutomationTriggerType;
          trigger_config?: BuilderInitial["trigger_config"] | null;
          is_active?: boolean | null;
          applies_to_all_numbers?: boolean | null;
          whatsapp_config_ids?: string[] | null;
        };
        steps?: ServerStepNode[];
      };
      if (cancelled) return;
      setInitial({
        id: body.automation.id,
        name: body.automation.name ?? "",
        description: body.automation.description ?? "",
        trigger_type: body.automation.trigger_type as AutomationTriggerType,
        trigger_config: body.automation.trigger_config ?? {},
        is_active: !!body.automation.is_active,
        applies_to_all_numbers: body.automation.applies_to_all_numbers !== false,
        whatsapp_config_ids: Array.isArray(body.automation.whatsapp_config_ids)
          ? body.automation.whatsapp_config_ids
          : [],
        steps: fromServerSteps((body.steps ?? []) as ServerStepNode[]),
      });
    }
    void load();
    return () => {
      cancelled = true;
    };
  }, [id, t]);

  if (error) {
    return (
      <div className="flex h-screen flex-col items-center justify-center gap-3">
        <p className="text-sm text-red-400">{error}</p>
        <button
          type="button"
          onClick={() => void navigate({ to: "/automations" })}
          className="text-sm text-primary hover:text-primary/80"
        >
          {t("back")}
        </button>
      </div>
    );
  }

  if (!initial) {
    return (
      <div className="flex h-screen items-center justify-center">
        <Loader2 className="h-6 w-6 animate-spin text-primary" />
      </div>
    );
  }

  return <AutomationBuilder initial={initial} />;
}
