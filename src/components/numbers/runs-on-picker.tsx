"use client";

import { useTranslations } from "use-intl";
import { Globe } from "lucide-react";
import {
  hasMinClientNumberRole,
  useAuth,
  type AuthNumberSummary,
  type ClientEffectiveNumberRole,
} from "@/hooks/use-auth";
import { Checkbox } from "@/components/ui/checkbox";
import { NumberBadge } from "@/components/numbers/number-badge";
import { cn } from "@/lib/utils";

export interface RunsOnClientRow {
  applies_to_all_numbers?: boolean | null;
  whatsapp_config_ids?: readonly string[] | null;
}

export function canEditRunsOnClient(
  isWorkspaceAdmin: boolean,
  numberRole: (configId: string) => ClientEffectiveNumberRole | null,
  row: RunsOnClientRow,
): boolean {
  if (isWorkspaceAdmin) return true;
  if (row.applies_to_all_numbers !== false) return false;
  const ids = row.whatsapp_config_ids ?? [];
  return (
    ids.length > 0 &&
    ids.every((id) => hasMinClientNumberRole(numberRole(id), "manager"))
  );
}

export function defaultRunsOnForScope(
  isWorkspaceAdmin: boolean,
  selectedNumberId: string | null | undefined,
  numbers: readonly AuthNumberSummary[],
): { applies_to_all_numbers: boolean; whatsapp_config_ids: string[] } {
  if (selectedNumberId) {
    const match = numbers.find((n) => n.id === selectedNumberId);
    if (
      match &&
      (isWorkspaceAdmin || hasMinClientNumberRole(match.my_role, "manager"))
    ) {
      return { applies_to_all_numbers: false, whatsapp_config_ids: [match.id] };
    }
  }
  if (isWorkspaceAdmin) {
    return { applies_to_all_numbers: true, whatsapp_config_ids: [] };
  }
  const managed = numbers
    .filter((n) => hasMinClientNumberRole(n.my_role, "manager"))
    .map((n) => n.id);
  return { applies_to_all_numbers: false, whatsapp_config_ids: managed };
}

export function RunsOnBadges({
  appliesToAll,
  selectedIds,
  className,
}: {
  appliesToAll?: boolean | null;
  selectedIds?: readonly string[] | null;
  className?: string;
}) {
  const t = useTranslations("Numbers.runsOn");
  const { numbers } = useAuth();

  if (appliesToAll !== false) {
    return (
      <span
        className={cn(
          "inline-flex items-center gap-1 rounded-full border border-border bg-muted/60 px-2 py-0.5 text-[10px] font-medium text-muted-foreground",
          className,
        )}
      >
        <Globe className="h-2.5 w-2.5 shrink-0" />
        {t("allNumbersBadge")}
      </span>
    );
  }

  const ids = selectedIds ?? [];
  const byId = new Map(numbers.map((n) => [n.id, n]));
  return (
    <div className={cn("flex flex-wrap items-center gap-1", className)}>
      {ids.map((id) => {
        const num = byId.get(id);
        return num ? (
          <NumberBadge key={id} number={num} size="xs" />
        ) : (
          <span
            key={id}
            className="inline-flex items-center rounded-full border border-border bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground"
          >
            {id.slice(0, 8)}
          </span>
        );
      })}
    </div>
  );
}

export function RunsOnPicker({
  appliesToAll,
  selectedIds,
  onChange,
  disabled = false,
  className,
}: {
  appliesToAll: boolean;
  selectedIds: string[];
  onChange: (next: { appliesToAll: boolean; selectedIds: string[] }) => void;
  disabled?: boolean;
  className?: string;
}) {
  const t = useTranslations("Numbers.runsOn");
  const { isWorkspaceAdmin, numbers } = useAuth();

  const eligibleNumbers = isWorkspaceAdmin
    ? numbers
    : numbers.filter((n) => hasMinClientNumberRole(n.my_role, "manager"));

  const toggleId = (id: string, checked: boolean) => {
    if (disabled) return;
    if (checked) {
      const next = selectedIds.includes(id) ? selectedIds : [...selectedIds, id];
      onChange({ appliesToAll: false, selectedIds: next });
      return;
    }
    const next = selectedIds.filter((x) => x !== id);
    if (next.length === 0) return;
    onChange({ appliesToAll: false, selectedIds: next });
  };

  return (
    <div className={cn("space-y-2", className)}>
      <div className="text-xs font-medium text-muted-foreground">
        {t("label")}
      </div>

      {isWorkspaceAdmin && (
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            disabled={disabled}
            onClick={() => onChange({ appliesToAll: true, selectedIds })}
            className={cn(
              "inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1.5 text-xs transition-colors",
              appliesToAll
                ? "border-primary bg-primary/10 font-medium text-foreground"
                : "border-border bg-muted/40 text-muted-foreground hover:text-foreground",
              disabled && "opacity-60",
            )}
          >
            <Globe className="h-3.5 w-3.5 shrink-0" />
            {t("allNumbersOption")}
          </button>
          <button
            type="button"
            disabled={disabled}
            onClick={() => {
              const fallback =
                selectedIds.length > 0
                  ? selectedIds
                  : eligibleNumbers[0]
                    ? [eligibleNumbers[0].id]
                    : [];
              onChange({ appliesToAll: false, selectedIds: fallback });
            }}
            className={cn(
              "inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1.5 text-xs transition-colors",
              !appliesToAll
                ? "border-primary bg-primary/10 font-medium text-foreground"
                : "border-border bg-muted/40 text-muted-foreground hover:text-foreground",
              disabled && "opacity-60",
            )}
          >
            {t("specificNumbersOption")}
          </button>
        </div>
      )}

      {(!appliesToAll || !isWorkspaceAdmin) && (
        <div className="space-y-1.5 rounded-md border border-border bg-muted/30 p-2.5">
          {eligibleNumbers.length === 0 ? (
            <p className="text-xs text-muted-foreground">{t("noManagedNumbers")}</p>
          ) : (
            eligibleNumbers.map((num) => {
              const checked = selectedIds.includes(num.id);
              const disableUncheck = checked && selectedIds.length === 1;
              return (
                <label
                  key={num.id}
                  className={cn(
                    "flex items-center gap-2 rounded px-1.5 py-1 text-xs",
                    disabled || disableUncheck
                      ? "cursor-default"
                      : "cursor-pointer hover:bg-muted/60",
                  )}
                >
                  <Checkbox
                    checked={checked}
                    disabled={disabled || disableUncheck}
                    onCheckedChange={(v) => toggleId(num.id, v === true)}
                  />
                  <NumberBadge number={num} size="xs" />
                </label>
              );
            })
          )}
        </div>
      )}
    </div>
  );
}
