"use client";

import { AlertTriangle, CheckCircle2 } from "lucide-react";
import { useTranslations } from "use-intl";
import type { AuthNumberSummary, ClientNumberRole } from "@/hooks/use-auth";
import { cn } from "@/lib/utils";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { NumberBadge } from "@/components/numbers/number-badge";

export function grantsRecordToArray(
  grants: Record<string, ClientNumberRole | "none">,
): { whatsapp_config_id: string; role: ClientNumberRole }[] {
  return Object.entries(grants)
    .filter(([, role]) => role !== "none")
    .map(([whatsapp_config_id, role]) => ({
      whatsapp_config_id,
      role: role as ClientNumberRole,
    }));
}

export function NumberAccessMatrix({
  numbers,
  workspaceRole,
  onWorkspaceRoleChange,
  grants,
  onGrantChange,
  onSelectAllAgent,
}: {
  numbers: AuthNumberSummary[];
  workspaceRole: "admin" | "member";
  onWorkspaceRoleChange: (next: "admin" | "member") => void;
  grants: Record<string, ClientNumberRole | "none">;
  onGrantChange: (configId: string, role: ClientNumberRole | "none") => void;
  onSelectAllAgent?: () => void;
}) {
  const t = useTranslations("Settings.addUser");
  const tRoles = useTranslations("Numbers.roles");

  const activeGrants = grantsRecordToArray(grants);

  return (
    <div className="space-y-3">
      <div className="space-y-1.5">
        <Label>{t("workspaceRoleLabel")}</Label>
        <div className="grid grid-cols-2 gap-2">
          <button
            type="button"
            onClick={() => onWorkspaceRoleChange("member")}
            className={cn(
              "rounded-lg border px-3 py-2 text-left text-xs transition-colors",
              workspaceRole === "member"
                ? "border-primary bg-primary/10 text-foreground"
                : "border-border bg-card text-muted-foreground hover:bg-muted/50",
            )}
          >
            <p className="font-semibold">{t("roleMemberTitle")}</p>
            <p className="mt-0.5 text-[11px] opacity-80">
              {t("roleMemberDesc")}
            </p>
          </button>
          <button
            type="button"
            onClick={() => onWorkspaceRoleChange("admin")}
            className={cn(
              "rounded-lg border px-3 py-2 text-left text-xs transition-colors",
              workspaceRole === "admin"
                ? "border-primary bg-primary/10 text-foreground"
                : "border-border bg-card text-muted-foreground hover:bg-muted/50",
            )}
          >
            <p className="font-semibold">{t("roleAdminTitle")}</p>
            <p className="mt-0.5 text-[11px] opacity-80">
              {t("roleAdminDesc")}
            </p>
          </button>
        </div>
      </div>

      {workspaceRole === "admin" ? (
        <Alert className="border-emerald-500/30 bg-emerald-500/10">
          <CheckCircle2 className="size-4 text-emerald-500" />
          <AlertDescription className="text-xs">
            {t("adminAccessHint")}
          </AlertDescription>
        </Alert>
      ) : (
        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <Label>{t("numberAccessLabel")}</Label>
            {onSelectAllAgent && numbers.length > 0 ? (
              <Button
                type="button"
                variant="ghost"
                size="xs"
                onClick={onSelectAllAgent}
              >
                {t("selectAllAgent")}
              </Button>
            ) : null}
          </div>

          {numbers.length === 0 ? (
            <Alert className="border-amber-500/40 bg-amber-500/10">
              <AlertTriangle className="size-4 text-amber-500" />
              <AlertDescription className="text-xs">
                {t("noWorkspaceNumbers")}
              </AlertDescription>
            </Alert>
          ) : (
            <div className="max-h-48 divide-y divide-border overflow-y-auto rounded-lg border border-border">
              {numbers.map((n) => {
                const role = grants[n.id] ?? "none";
                return (
                  <div
                    key={n.id}
                    className="flex items-center justify-between gap-3 px-3 py-2"
                  >
                    <div className="min-w-0 flex-1">
                      <NumberBadge number={n} size="sm" />
                      {n.display_phone_number ? (
                        <p className="mt-0.5 truncate text-[11px] text-muted-foreground">
                          {n.display_phone_number}
                        </p>
                      ) : null}
                    </div>
                    <Select
                      value={role}
                      onValueChange={(v) =>
                        v &&
                        onGrantChange(
                          n.id,
                          v as ClientNumberRole | "none",
                        )
                      }
                    >
                      <SelectTrigger className="w-32">
                        <SelectValue>
                          {role === "none" ? t("noAccess") : tRoles(role)}
                        </SelectValue>
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="none">{t("noAccess")}</SelectItem>
                        <SelectItem value="viewer">
                          {tRoles("viewer")}
                        </SelectItem>
                        <SelectItem value="agent">
                          {tRoles("agent")}
                        </SelectItem>
                        <SelectItem value="manager">
                          {tRoles("manager")}
                        </SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                );
              })}
            </div>
          )}

          {numbers.length > 0 && activeGrants.length === 0 ? (
            <Alert className="border-amber-500/40 bg-amber-500/10">
              <AlertTriangle className="size-4 text-amber-500" />
              <AlertDescription className="text-xs">
                {t("memberNeedsOneNumber")}
              </AlertDescription>
            </Alert>
          ) : null}
        </div>
      )}
    </div>
  );
}
