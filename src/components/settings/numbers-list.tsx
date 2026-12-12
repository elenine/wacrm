"use client";

import { useCallback, useEffect, useState } from "react";
import {
  AlertTriangle,
  Clock,
  Loader2,
  Phone,
  Plus,
  Settings2,
  Users,
} from "lucide-react";
import { toast } from "sonner";
import { useTranslations } from "use-intl";
import { useAuth, type ClientEffectiveNumberRole } from "@/hooks/use-auth";
import { apiFetch, ApiClientError } from "@/lib/api-client";
import { numberColorClass } from "@/lib/numbers/colors";
import { cn } from "@/lib/utils";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { SettingsPanelHead } from "@/components/settings/settings-panel-head";
import { numberDisplayName } from "@/components/numbers/number-badge";

interface ConfigListRow {
  id: string;
  label: string | null;
  display_phone_number: string | null;
  verified_name: string | null;
  status: string;
  is_default: boolean;
  color: string;
  avatar_url: string | null;
  member_count: number;
  my_role: ClientEffectiveNumberRole | null;
  registered_at: string | null;
  last_registration_error: string | null;
}

export function NumbersList({
  onSelect,
  onAdd,
}: {
  onSelect: (id: string) => void;
  onAdd: () => void;
}) {
  const t = useTranslations("Settings.numbers");
  const tRoles = useTranslations("Numbers.roles");
  const { isWorkspaceAdmin, numbers: authNumbers } = useAuth();
  const [rows, setRows] = useState<ConfigListRow[]>([]);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await apiFetch<{ configs: ConfigListRow[] }>(
        "/api/whatsapp/config?list=1",
        { cache: "no-store" },
      );
      setRows(res.configs ?? []);
    } catch (err) {
      toast.error(
        err instanceof ApiClientError ? err.message : t("loadFailed"),
      );
    } finally {
      setLoading(false);
    }
  }, [t]);

  useEffect(() => {
    void load();
  }, [load]);

  const hoursById = new Map(authNumbers.map((n) => [n.id, n]));

  if (loading) {
    return (
      <section className="animate-in fade-in-50 duration-200">
        <SettingsPanelHead title={t("title")} description={t("description")} />
        <div className="flex items-center justify-center py-12">
          <Loader2 className="size-6 animate-spin text-primary" />
        </div>
      </section>
    );
  }

  return (
    <section className="animate-in fade-in-50 duration-200 space-y-6">
      <SettingsPanelHead
        title={t("title")}
        description={t("description")}
        action={
          isWorkspaceAdmin ? (
            <Button onClick={onAdd}>
              <Plus className="size-4" />
              {t("addNumber")}
            </Button>
          ) : undefined
        }
      />

      {rows.length === 0 ? (
        <Card>
          <CardContent className="flex flex-col items-center justify-center py-12 text-center">
            <div className="mb-3 flex size-12 items-center justify-center rounded-full bg-muted text-muted-foreground">
              <Phone className="size-6" />
            </div>
            <h3 className="text-base font-semibold text-foreground">
              {isWorkspaceAdmin ? t("emptyAdminTitle") : t("emptyMemberTitle")}
            </h3>
            <p className="mt-1 max-w-md text-sm text-muted-foreground">
              {isWorkspaceAdmin ? t("emptyAdminDesc") : t("emptyMemberDesc")}
            </p>
            {isWorkspaceAdmin ? (
              <Button className="mt-5" onClick={onAdd}>
                <Plus className="size-4" />
                {t("addNumber")}
              </Button>
            ) : null}
          </CardContent>
        </Card>
      ) : (
        <div className="grid gap-4 md:grid-cols-2">
          {rows.map((item) => {
            const palette = numberColorClass(item.color);
            const summary = hoursById.get(item.id);
            const canManage = isWorkspaceAdmin || item.my_role === "manager";
            const regPending = item.status === "connected" && !item.registered_at;

            return (
              <Card key={item.id} className="overflow-hidden">
                <CardContent className="p-5">
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex min-w-0 items-center gap-3">
                      <div
                        className={cn(
                          "flex size-10 shrink-0 items-center justify-center rounded-full text-sm font-semibold text-white",
                          palette.dot,
                        )}
                      >
                        {numberDisplayName(item).charAt(0).toUpperCase()}
                      </div>
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <h3 className="truncate text-sm font-semibold text-foreground">
                            {numberDisplayName(item)}
                          </h3>
                          {item.is_default ? (
                            <Badge variant="outline" className="text-[10px]">
                              {t("defaultBadge")}
                            </Badge>
                          ) : null}
                          {!isWorkspaceAdmin && item.my_role ? (
                            <Badge variant="secondary" className="text-[10px]">
                              {tRoles(item.my_role)}
                            </Badge>
                          ) : null}
                        </div>
                        <p className="truncate text-xs text-muted-foreground">
                          {item.display_phone_number || t("noPhoneYet")}
                          {item.verified_name ? ` · ${item.verified_name}` : ""}
                        </p>
                      </div>
                    </div>

                    {canManage ? (
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => onSelect(item.id)}
                      >
                        <Settings2 className="size-3.5" />
                        {t("manage")}
                      </Button>
                    ) : null}
                  </div>

                  <div className="mt-4 flex flex-wrap items-center gap-2 text-xs">
                    <span
                      className={cn(
                        "inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 font-medium",
                        item.status === "connected" && !regPending
                          ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-600 dark:text-emerald-300"
                          : regPending
                            ? "border-amber-500/30 bg-amber-500/10 text-amber-600 dark:text-amber-300"
                            : "border-red-500/30 bg-red-500/10 text-red-600 dark:text-red-300",
                      )}
                    >
                      <span
                        className={cn(
                          "size-1.5 rounded-full",
                          item.status === "connected" && !regPending
                            ? "bg-emerald-500"
                            : regPending
                              ? "bg-amber-500"
                              : "bg-red-500",
                        )}
                      />
                      {item.status !== "connected"
                        ? t("statusDisconnected")
                        : regPending
                          ? t("statusRegPending")
                          : t("statusConnected")}
                    </span>

                    {summary?.business_hours_enabled ? (
                      <span className="inline-flex items-center gap-1 rounded-full border border-border bg-muted/50 px-2 py-0.5 text-muted-foreground">
                        <Clock className="size-3" />
                        {summary.open_now ? t("openNow") : t("closedNow")}
                      </span>
                    ) : null}

                    <span className="ml-auto inline-flex items-center gap-1 text-muted-foreground">
                      <Users className="size-3.5" />
                      {t("peopleCount", { count: item.member_count })}
                    </span>
                  </div>

                  {item.last_registration_error ? (
                    <div className="mt-3 flex items-start gap-1.5 rounded-md border border-amber-500/30 bg-amber-500/10 px-2.5 py-1.5 text-xs text-amber-700 dark:text-amber-300">
                      <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
                      <span className="line-clamp-2">
                        {item.last_registration_error}
                      </span>
                    </div>
                  ) : null}
                </CardContent>
              </Card>
            );
          })}
        </div>
      )}
    </section>
  );
}
