"use client";

import { useCallback, useEffect, useState } from "react";
import { Link } from "@tanstack/react-router";
import { ArrowLeft, ExternalLink, Loader2, Lock } from "lucide-react";
import { toast } from "sonner";
import { useTranslations } from "use-intl";
import { useAuth } from "@/hooks/use-auth";
import { useNumberScope } from "@/hooks/use-number-scope";
import { apiFetch, ApiClientError } from "@/lib/api-client";
import { numberColorClass } from "@/lib/numbers/colors";
import { cn } from "@/lib/utils";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { numberDisplayName } from "@/components/numbers/number-badge";
import { WhatsAppConfig } from "@/components/settings/whatsapp-config";
import { NumberAccessTab } from "./access-tab";
import { NumberDangerTab } from "./danger-tab";
import { NumberGeneralTab } from "./general-tab";
import { NumberHoursTab } from "./hours-tab";
import { NumberRoutingTab } from "./routing-tab";
import type { NumberIdentityDto, NumberSettingsDto } from "./shared";
import { NumberWelcomeTab } from "./welcome-tab";

export type NumberSettingsSubTab =
  | "general"
  | "connection"
  | "access"
  | "hours"
  | "routing"
  | "welcome"
  | "danger";

export function NumberSettingsView({
  numberId,
  initialSubTab,
  onBack,
}: {
  numberId: string;
  initialSubTab?: string;
  onBack: () => void;
}) {
  const t = useTranslations("Settings.numbers");
  const { isWorkspaceAdmin } = useAuth();
  const { setScope } = useNumberScope();

  const [identity, setIdentity] = useState<NumberIdentityDto | null>(null);
  const [settings, setSettings] = useState<NumberSettingsDto | null>(null);
  const [loading, setLoading] = useState(true);
  const [forbidden, setForbidden] = useState(false);

  const allowedTabs: NumberSettingsSubTab[] = isWorkspaceAdmin
    ? ["general", "connection", "access", "hours", "routing", "welcome", "danger"]
    : ["general", "access", "hours", "routing", "welcome"];

  const initialTab: NumberSettingsSubTab =
    initialSubTab &&
    (allowedTabs as readonly string[]).includes(initialSubTab)
      ? (initialSubTab as NumberSettingsSubTab)
      : "general";

  const [subTab, setSubTab] = useState<NumberSettingsSubTab>(initialTab);

  useEffect(() => {
    if (
      initialSubTab &&
      (allowedTabs as readonly string[]).includes(initialSubTab)
    ) {
      setSubTab(initialSubTab as NumberSettingsSubTab);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialSubTab, isWorkspaceAdmin]);

  const load = useCallback(async () => {
    setLoading(true);
    setForbidden(false);
    try {
      const res = await apiFetch<{
        number: NumberIdentityDto;
        settings: NumberSettingsDto;
      }>(`/api/whatsapp/numbers/${numberId}/settings`, { cache: "no-store" });
      setIdentity(res.number);
      setSettings(res.settings);
    } catch (err) {
      if (err instanceof ApiClientError && err.status === 403) {
        setForbidden(true);
      } else {
        toast.error(
          err instanceof ApiClientError ? err.message : t("loadFailed"),
        );
      }
    } finally {
      setLoading(false);
    }
  }, [numberId, t]);

  useEffect(() => {
    void load();
  }, [load]);

  if (loading) {
    return (
      <div className="flex items-center justify-center py-12">
        <Loader2 className="size-6 animate-spin text-primary" />
      </div>
    );
  }

  if (forbidden || !identity || !settings) {
    return (
      <Card>
        <CardContent className="flex flex-col items-center justify-center py-12 text-center">
          <div className="mb-3 flex size-11 items-center justify-center rounded-full bg-muted text-muted-foreground">
            <Lock className="size-5" />
          </div>
          <h3 className="text-base font-semibold text-foreground">
            {t("forbiddenTitle")}
          </h3>
          <p className="mt-1 text-sm text-muted-foreground">
            {t("forbiddenDesc")}
          </p>
          <Button variant="outline" className="mt-4" onClick={onBack}>
            <ArrowLeft className="size-4" />
            {t("backToNumbers")}
          </Button>
        </CardContent>
      </Card>
    );
  }

  const palette = numberColorClass(settings.color);
  const displayName = numberDisplayName(identity);

  return (
    <section className="space-y-6 animate-in fade-in-50 duration-200">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <Button variant="ghost" size="sm" onClick={onBack}>
            <ArrowLeft className="size-4" />
            {t("backToNumbers")}
          </Button>
          <div className="flex items-center gap-3">
            <span
              className={cn(
                "flex size-9 shrink-0 items-center justify-center rounded-full text-sm font-semibold text-white",
                palette.dot,
              )}
            >
              {displayName.charAt(0).toUpperCase()}
            </span>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-lg font-semibold text-foreground">
                  {displayName}
                </h2>
                {identity.is_default ? (
                  <Badge variant="outline" className="text-[10px]">
                    {t("defaultBadge")}
                  </Badge>
                ) : null}
                <Badge
                  variant="outline"
                  className={cn(
                    "text-[10px]",
                    identity.status === "connected"
                      ? "border-emerald-500/40 text-emerald-500"
                      : "border-red-500/40 text-red-500",
                  )}
                >
                  {identity.status === "connected"
                    ? t("statusConnected")
                    : t("statusDisconnected")}
                </Badge>
              </div>
              <p className="text-xs text-muted-foreground">
                {identity.display_phone_number || t("noPhoneYet")}
                {identity.verified_name ? ` · ${identity.verified_name}` : ""}
              </p>
            </div>
          </div>
        </div>

        <Link
          to="/inbox"
          onClick={() => setScope(numberId)}
          className={buttonVariants({ variant: "outline", size: "sm" })}
        >
          <ExternalLink className="size-3.5" />
          {t("openInInbox")}
        </Link>
      </div>

      <Tabs
        value={subTab}
        onValueChange={(v) => v && setSubTab(v as NumberSettingsSubTab)}
      >
        <TabsList className="w-full flex-wrap justify-start">
          {allowedTabs.map((tab) => (
            <TabsTrigger key={tab} value={tab}>
              {t(`tabs.${tab}`)}
            </TabsTrigger>
          ))}
        </TabsList>

        <TabsContent value="general" className="mt-4">
          <NumberGeneralTab
            numberId={numberId}
            identity={identity}
            settings={settings}
            onSaved={(res) => {
              setIdentity(res.number);
              setSettings(res.settings);
            }}
          />
        </TabsContent>

        {isWorkspaceAdmin ? (
          <TabsContent value="connection" className="mt-4">
            <WhatsAppConfig lockedConfigId={numberId} />
          </TabsContent>
        ) : null}

        <TabsContent value="access" className="mt-4">
          <NumberAccessTab numberId={numberId} />
        </TabsContent>

        <TabsContent value="hours" className="mt-4">
          <NumberHoursTab
            numberId={numberId}
            settings={settings}
            onSaved={(res) => {
              setIdentity(res.number);
              setSettings(res.settings);
            }}
          />
        </TabsContent>

        <TabsContent value="routing" className="mt-4">
          <NumberRoutingTab
            numberId={numberId}
            settings={settings}
            onSaved={(res) => {
              setIdentity(res.number);
              setSettings(res.settings);
            }}
          />
        </TabsContent>

        <TabsContent value="welcome" className="mt-4">
          <NumberWelcomeTab
            numberId={numberId}
            settings={settings}
            onSaved={(res) => {
              setIdentity(res.number);
              setSettings(res.settings);
            }}
          />
        </TabsContent>

        {isWorkspaceAdmin ? (
          <TabsContent value="danger" className="mt-4">
            <NumberDangerTab
              numberId={numberId}
              numberName={displayName}
              onDeleted={onBack}
            />
          </TabsContent>
        ) : null}
      </Tabs>
    </section>
  );
}
