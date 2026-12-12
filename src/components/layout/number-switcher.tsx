"use client";

import { useState } from "react";
import { Link } from "@tanstack/react-router";
import {
  Check,
  ChevronsUpDown,
  PhoneOff,
  Plus,
  Settings2,
} from "lucide-react";
import { useTranslations } from "use-intl";
import { useAuth } from "@/hooks/use-auth";
import { useNumberScope } from "@/hooks/use-number-scope";
import { numberColorClass } from "@/lib/numbers/colors";
import { cn } from "@/lib/utils";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { Separator } from "@/components/ui/separator";
import { numberDisplayName } from "@/components/numbers/number-badge";

export function NumberSwitcher() {
  const t = useTranslations("Numbers");
  const { isWorkspaceAdmin, hasAnyNumberRole, profileLoading } = useAuth();
  const { scope, selectedNumber, numbers, setScope } = useNumberScope();
  const [open, setOpen] = useState(false);

  if (profileLoading) {
    return (
      <div className="border-b border-border px-3 py-2.5">
        <div className="h-11 animate-pulse rounded-lg bg-muted/60" />
      </div>
    );
  }

  const canManageAny = isWorkspaceAdmin || hasAnyNumberRole("manager");
  const totalUnread = numbers.reduce((acc, n) => acc + (n.unread_count ?? 0), 0);

  if (numbers.length === 0) {
    return (
      <div className="border-b border-border px-3 py-2.5">
        {isWorkspaceAdmin ? (
          <Link
            to="/settings"
            search={{ tab: "whatsapp", number: "new" }}
            className="flex items-center gap-2 rounded-lg border border-dashed border-primary/50 bg-primary/5 px-3 py-2 text-xs font-medium text-primary transition-colors hover:bg-primary/10"
          >
            <Plus className="size-3.5 shrink-0" />
            <span className="truncate">{t("connectWhatsapp")}</span>
          </Link>
        ) : (
          <div className="flex items-center gap-2.5 rounded-lg border border-border bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
            <PhoneOff className="size-3.5 shrink-0" />
            <div className="min-w-0 flex-1">
              <p className="truncate font-medium text-foreground">
                {t("noNumbersAssigned")}
              </p>
              <p className="truncate text-[11px] text-muted-foreground">
                {t("askAdminAccess")}
              </p>
            </div>
          </div>
        )}
      </div>
    );
  }

  if (numbers.length === 1) {
    const only = numbers[0];
    const palette = numberColorClass(only.color);
    const canManageOnly = isWorkspaceAdmin || only.my_role === "manager";
    return (
      <div className="border-b border-border px-3 py-2.5">
        <div className="flex items-center gap-2 rounded-lg border border-border bg-muted/40 px-2.5 py-2">
          <span className={cn("size-2.5 shrink-0 rounded-full", palette.dot)} />
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-1.5">
              <span className="truncate text-xs font-semibold text-foreground">
                {numberDisplayName(only)}
              </span>
              {!isWorkspaceAdmin ? (
                <span className="shrink-0 rounded bg-muted px-1 py-0.5 text-[10px] font-medium text-muted-foreground">
                  {t(`roles.${only.my_role}`)}
                </span>
              ) : null}
            </div>
            <p className="truncate text-[11px] text-muted-foreground">
              {only.display_phone_number || t("connected")}
            </p>
          </div>
          {canManageOnly ? (
            <Link
              to="/settings"
              search={{ tab: "whatsapp", number: only.id }}
              aria-label={t("manageNumbers")}
              className="rounded-md p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
            >
              <Settings2 className="size-3.5" />
            </Link>
          ) : null}
        </div>
      </div>
    );
  }

  return (
    <div className="border-b border-border px-3 py-2.5">
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger
          type="button"
          className="flex w-full items-center gap-2.5 rounded-lg border border-border bg-muted/40 px-2.5 py-2 text-left transition-colors hover:bg-muted focus:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          {selectedNumber ? (
            <>
              <span
                className={cn(
                  "size-2.5 shrink-0 rounded-full",
                  numberColorClass(selectedNumber.color).dot,
                )}
              />
              <div className="min-w-0 flex-1">
                <p className="truncate text-xs font-semibold text-foreground">
                  {numberDisplayName(selectedNumber)}
                </p>
                <p className="truncate text-[11px] text-muted-foreground">
                  {selectedNumber.display_phone_number ||
                    (!isWorkspaceAdmin
                      ? t(`roles.${selectedNumber.my_role}`)
                      : "")}
                </p>
              </div>
            </>
          ) : (
            <>
              <div className="flex -space-x-1 shrink-0">
                {numbers.slice(0, 3).map((n) => (
                  <span
                    key={n.id}
                    className={cn(
                      "size-2.5 rounded-full ring-1 ring-card",
                      numberColorClass(n.color).dot,
                    )}
                  />
                ))}
              </div>
              <div className="min-w-0 flex-1">
                <p className="truncate text-xs font-semibold text-foreground">
                  {t("allMyNumbers")}
                </p>
                <p className="truncate text-[11px] text-muted-foreground">
                  {t("numberCount", { count: numbers.length })}
                </p>
              </div>
            </>
          )}
          <ChevronsUpDown className="size-3.5 shrink-0 text-muted-foreground" />
        </PopoverTrigger>

        <PopoverContent
          align="start"
          sideOffset={6}
          className="w-60 p-1.5"
        >
          <button
            type="button"
            onClick={() => {
              setScope("all");
              setOpen(false);
            }}
            className={cn(
              "flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs transition-colors hover:bg-muted",
              scope === "all" && "bg-primary/10 text-primary font-medium",
            )}
          >
            <div className="flex -space-x-1 shrink-0">
              {numbers.slice(0, 3).map((n) => (
                <span
                  key={n.id}
                  className={cn(
                    "size-2 rounded-full ring-1 ring-popover",
                    numberColorClass(n.color).dot,
                  )}
                />
              ))}
            </div>
            <span className="flex-1 truncate">
              {t("allMyNumbersCount", { count: numbers.length })}
            </span>
            {totalUnread > 0 ? (
              <span className="rounded-full bg-muted px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">
                {totalUnread}
              </span>
            ) : null}
            {scope === "all" ? <Check className="size-3.5 shrink-0" /> : null}
          </button>

          <Separator className="my-1" />

          <div className="max-h-56 space-y-0.5 overflow-y-auto">
            {numbers.map((n) => {
              const isSelected = scope === n.id;
              const palette = numberColorClass(n.color);
              return (
                <button
                  key={n.id}
                  type="button"
                  onClick={() => {
                    setScope(n.id);
                    setOpen(false);
                  }}
                  className={cn(
                    "flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs transition-colors hover:bg-muted",
                    isSelected && "bg-primary/10 text-primary",
                  )}
                >
                  <span
                    className={cn("size-2.5 shrink-0 rounded-full", palette.dot)}
                  />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5">
                      <span className="truncate font-medium">
                        {numberDisplayName(n)}
                      </span>
                      {n.status !== "connected" ? (
                        <span className="shrink-0 text-[10px] text-amber-400">
                          · {t("disconnected")}
                        </span>
                      ) : n.business_hours_enabled && !n.open_now ? (
                        <span className="shrink-0 text-[10px] text-muted-foreground">
                          · {t("away")}
                        </span>
                      ) : null}
                    </div>
                    <p className="truncate text-[11px] text-muted-foreground">
                      {n.display_phone_number || ""}
                      {!isWorkspaceAdmin
                        ? `${n.display_phone_number ? " · " : ""}${t(`roles.${n.my_role}`)}`
                        : ""}
                    </p>
                  </div>
                  {(n.unread_count ?? 0) > 0 ? (
                    <span className="rounded-full bg-primary/15 px-1.5 py-0.5 text-[10px] font-semibold text-primary">
                      {n.unread_count}
                    </span>
                  ) : null}
                  {isSelected ? <Check className="size-3.5 shrink-0" /> : null}
                </button>
              );
            })}
          </div>

          {canManageAny ? (
            <>
              <Separator className="my-1" />
              <Link
                to="/settings"
                search={{ tab: "whatsapp" }}
                onClick={() => setOpen(false)}
                className="flex items-center gap-2 rounded-md px-2 py-1.5 text-xs text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
              >
                <Settings2 className="size-3.5" />
                <span>{t("manageNumbers")}</span>
              </Link>
              {isWorkspaceAdmin ? (
                <Link
                  to="/settings"
                  search={{ tab: "whatsapp", number: "new" }}
                  onClick={() => setOpen(false)}
                  className="flex items-center gap-2 rounded-md px-2 py-1.5 text-xs text-primary transition-colors hover:bg-primary/10"
                >
                  <Plus className="size-3.5" />
                  <span>{t("addWhatsappNumber")}</span>
                </Link>
              ) : null}
            </>
          ) : null}
        </PopoverContent>
      </Popover>
    </div>
  );
}
