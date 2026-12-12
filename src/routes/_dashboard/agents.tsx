import { useEffect, useState } from "react";
import { createFileRoute } from "@tanstack/react-router";
import { useTranslations } from "use-intl";
import { Bot, Sparkles, Settings2, BarChart3 } from "lucide-react";

import { getT } from "@/lib/i18n/translate";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import { AiPlayground } from "@/components/agents/ai-playground";
import { AiUsageCard } from "@/components/agents/ai-usage";
import { NumberAiConfig } from "@/components/agents/number-ai-config";
import { AiConfig } from "@/components/settings/ai-config";
import { AiKnowledgeCard } from "@/components/settings/ai-knowledge";
import { NumberBadge } from "@/components/numbers/number-badge";
import { ScopeGate } from "@/components/numbers/scope-gate";
import { Button } from "@/components/ui/button";
import { hasMinClientNumberRole, useAuth } from "@/hooks/use-auth";
import { useNumberScope } from "@/hooks/use-number-scope";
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
  const {
    accountId,
    accountRole,
    isWorkspaceAdmin,
    hasAnyNumberRole,
    numbers,
  } = useAuth();
  const { selectedNumber, setScope, canActInScope } = useNumberScope();
  const canViewUsage = accountRole ? canEditSettings(accountRole) : false;
  const managedNumbers = numbers.filter((n) =>
    hasMinClientNumberRole(n.my_role, "manager"),
  );
  const canManageScopedNumber = selectedNumber
    ? canActInScope("manager")
    : isWorkspaceAdmin || hasAnyNumberRole("manager");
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
    <ScopeGate>
      <div>
        <div className="flex flex-wrap items-center gap-2">
          <Bot className="h-6 w-6 text-primary" />
          <h1 className="text-2xl font-bold tracking-tight text-foreground">
            {t("title")}
          </h1>
          {selectedNumber && <NumberBadge number={selectedNumber} />}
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

            <TabsContent value="setup" className="mt-4 space-y-4">
              {selectedNumber ? (
                canManageScopedNumber ? (
                  <>
                    <NumberAiConfig number={selectedNumber} />
                    {isWorkspaceAdmin ? (
                      <AiConfig />
                    ) : (
                      <AiKnowledgeCard
                        accountId={accountId}
                        canEdit={true}
                        hasEmbeddingsKey={true}
                      />
                    )}
                  </>
                ) : (
                  <div className="rounded-xl border border-border bg-card p-6 text-sm text-muted-foreground">
                    {t("managerRequired")}
                  </div>
                )
              ) : isWorkspaceAdmin ? (
                <AiConfig />
              ) : managedNumbers.length > 0 ? (
                <>
                  <div className="rounded-xl border border-border bg-card p-5 space-y-3">
                    <h2 className="text-sm font-semibold text-foreground">
                      {t("pickNumberTitle")}
                    </h2>
                    <p className="text-xs text-muted-foreground">
                      {t("pickNumberDesc")}
                    </p>
                    <div className="flex flex-wrap gap-2">
                      {managedNumbers.map((num) => (
                        <Button
                          key={num.id}
                          type="button"
                          variant="outline"
                          size="sm"
                          onClick={() => setScope(num.id)}
                        >
                          <NumberBadge number={num} size="xs" />
                        </Button>
                      ))}
                    </div>
                  </div>
                  <AiKnowledgeCard
                    accountId={accountId}
                    canEdit={true}
                    hasEmbeddingsKey={true}
                  />
                </>
              ) : (
                <div className="rounded-xl border border-border bg-card p-6 text-sm text-muted-foreground">
                  {t("managerRequired")}
                </div>
              )}
            </TabsContent>

            {canViewUsage && (
              <TabsContent value="usage" className="mt-4">
                <AiUsageCard />
              </TabsContent>
            )}
          </Tabs>
        )}
      </div>
    </ScopeGate>
  );
}
