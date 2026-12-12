import { useMemo, type ReactNode } from "react";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useTranslations } from "use-intl";

import { getT } from "@/lib/i18n/translate";
import { useAuth } from "@/hooks/use-auth";
import { useTheme } from "@/hooks/use-theme";
import { SettingsRail } from "@/components/settings/settings-rail";
import { SettingsOverview } from "@/components/settings/settings-overview";
import { ProfileForm } from "@/components/settings/profile-form";
import { SecurityPanel } from "@/components/settings/security-panel";
import { AppearancePanel } from "@/components/settings/appearance-panel";
import { NumbersList } from "@/components/settings/numbers-list";
import { AddNumberWizard } from "@/components/settings/add-number-wizard";
import { NumberSettingsView } from "@/components/settings/number-settings/number-settings-view";
import { TemplateManager } from "@/components/settings/template-manager";
import { QuickRepliesManager } from "@/components/settings/quick-replies-manager";
import { FieldsAndTagsPanel } from "@/components/settings/fields-and-tags-panel";
import { DealsSettings } from "@/components/settings/deals-settings";
import { InboxSettings } from "@/components/settings/inbox-settings";
import { MembersTab } from "@/components/settings/members-tab";
import { ApiKeysSettings } from "@/components/settings/api-keys-settings";
import {
  resolveSection,
  type SettingsSection,
} from "@/components/settings/settings-sections";

const tSidebar = getT("Sidebar");

export const Route = createFileRoute("/_dashboard/settings")({
  validateSearch: (
    search: Record<string, unknown>,
  ): { tab?: string; number?: string; sub?: string } => ({
    tab: typeof search.tab === "string" ? search.tab : undefined,
    number: typeof search.number === "string" ? search.number : undefined,
    sub: typeof search.sub === "string" ? search.sub : undefined,
  }),
  head: () => ({
    meta: [{ title: `${tSidebar("settings")} | wacrm` }],
  }),
  component: SettingsPage,
});

function SettingsPage() {
  const navigate = useNavigate();
  const search = Route.useSearch();
  const { defaultCurrency, numbers, isWorkspaceAdmin } = useAuth();
  const { mode } = useTheme();
  const t = useTranslations("Settings");

  const section = resolveSection(search.tab ?? null);

  const go = (next: SettingsSection) => {
    void navigate({
      to: "/settings",
      search: { tab: next },
      replace: true,
    });
  };

  const goWhatsapp = (number?: string, sub?: string) => {
    void navigate({
      to: "/settings",
      search: {
        tab: "whatsapp",
        ...(number ? { number } : {}),
        ...(sub ? { sub } : {}),
      },
      replace: true,
    });
  };

  const hints: Partial<Record<SettingsSection, ReactNode>> = useMemo(
    () => ({
      whatsapp: numbers.length > 0 ? String(numbers.length) : undefined,
      appearance: mode.charAt(0).toUpperCase() + mode.slice(1),
      deals: defaultCurrency,
    }),
    [mode, defaultCurrency, numbers.length],
  );

  const whatsappPanel: ReactNode =
    search.number === "new" && isWorkspaceAdmin ? (
      <AddNumberWizard
        onCancel={() => goWhatsapp()}
        onCreated={(id) => goWhatsapp(id)}
      />
    ) : search.number && search.number !== "new" ? (
      <NumberSettingsView
        numberId={search.number}
        initialSubTab={search.sub}
        onBack={() => goWhatsapp()}
      />
    ) : (
      <NumbersList
        onSelect={(id) => goWhatsapp(id)}
        onAdd={() => goWhatsapp("new")}
      />
    );

  const panel: Record<SettingsSection, ReactNode> = {
    overview: <SettingsOverview onSelect={go} />,
    profile: <ProfileForm />,
    security: <SecurityPanel />,
    appearance: <AppearancePanel />,
    whatsapp: whatsappPanel,
    templates: <TemplateManager />,
    "quick-replies": <QuickRepliesManager />,
    fields: <FieldsAndTagsPanel />,
    inbox: <InboxSettings />,
    deals: <DealsSettings />,
    members: <MembersTab />,
    api: <ApiKeysSettings />,
  };

  return (
    <div>
      <div>
        <h1 className="text-2xl font-bold tracking-tight text-foreground">
          {t("pageTitle")}
        </h1>
        <p className="mt-1 text-sm text-muted-foreground">{t("pageDesc")}</p>
      </div>

      <div className="mt-6 grid gap-6 lg:grid-cols-[236px_minmax(0,1fr)] lg:items-start">
        <SettingsRail active={section} onSelect={go} hints={hints} />
        <div className="min-w-0">{panel[section]}</div>
      </div>
    </div>
  );
}
