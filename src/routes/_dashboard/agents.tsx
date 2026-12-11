import { useEffect, useState } from "react";
import { createFileRoute } from "@tanstack/react-router";
import { useTranslations } from "use-intl";
import { Bot, Sparkles, Settings2, BarChart3 } from "lucide-react";

import { getT } from "@/lib/i18n/translate";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import { AiPlayground } from "@/components/agents/ai-playground";
import { AiUsageCard } from "@/components/agents/ai-usage";
import { AiConfig } from "@/components/settings/ai-config";
import { useAuth } from "@/hooks/use-auth";
import { canEditSettings } from "@/lib/auth/roles";

const tSidebar = getT("Sidebar");

type Tab = "playground" | "setup" | "usage";

export const Route = createFileRoute("/_dashboard/agents")({
  head: () => ({
    meta: [{ title: `${tSidebar("aiAgents")} | wacrm` }],
  }),
  component: AgentsPage,
});

function AgentsPage() {
  const t = useTranslations("Agents");
  const { accountRole } = useAuth();
  const canViewUsage = accountRole ? canEditSettings(accountRole) : false;
  const [tab, setTab] = useState<Tab>("playground");
  const [decided, setDecided] = useState(false);

  // Land first-time users on Setup, returning users on the Playground.
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const res = await fetch("/api/ai/config", {
          credentials: "same-origin",
        });
        const data = (await res.json().catch(() => ({}))) as {
          configured?: boolean;
        };
        if (!cancelled) setTab(data?.configured ? "playground" : "setup");
      } catch {
        if (!cancelled) setTab("setup");
      } finally {
        if (!cancelled) setDecided(true);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  return (
    <div>
      <div className="flex items-center gap-2">
        <Bot className="h-6 w-6 text-primary" />
        <h1 className="text-2xl font-bold tracking-tight text-foreground">
          {t("title")}
        </h1>
      </div>
      <p className="mt-1 text-sm text-muted-foreground">{t("description")}</p>

      {decided && (
        <Tabs
          value={tab}
          onValueChange={(v) => setTab(v as Tab)}
          className="mt-6"
        >
          <TabsList>
            <TabsTrigger value="playground">
              <Sparkles className="mr-1.5 h-4 w-4" /> {t("tabPlayground")}
            </TabsTrigger>
            <TabsTrigger value="setup">
              <Settings2 className="mr-1.5 h-4 w-4" /> {t("tabSetup")}
            </TabsTrigger>
            {canViewUsage && (
              <TabsTrigger value="usage">
                <BarChart3 className="mr-1.5 h-4 w-4" /> {t("tabUsage")}
              </TabsTrigger>
            )}
          </TabsList>

          <TabsContent value="playground" className="mt-4">
            <AiPlayground onGoToSetup={() => setTab("setup")} />
          </TabsContent>

          <TabsContent value="setup" className="mt-4">
            <AiConfig />
          </TabsContent>

          {canViewUsage && (
            <TabsContent value="usage" className="mt-4">
              <AiUsageCard />
            </TabsContent>
          )}
        </Tabs>
      )}
    </div>
  );
}
