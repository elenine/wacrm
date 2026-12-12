"use client";

import { useTranslations } from "use-intl";
import { cn } from "@/lib/utils";
import type { ClientEffectiveNumberRole } from "@/hooks/use-auth";
import { numberColorClass } from "@/lib/numbers/colors";

export interface NumberBadgeSource {
  id?: string;
  label?: string | null;
  verified_name?: string | null;
  display_phone_number?: string | null;
  color?: string | null;
}

export function numberDisplayName(n: NumberBadgeSource | null | undefined): string {
  if (!n) return "WhatsApp";
  return (
    n.label?.trim() ||
    n.verified_name?.trim() ||
    n.display_phone_number?.trim() ||
    "WhatsApp"
  );
}

export function NumberBadge({
  number,
  size = "sm",
  showRole = false,
  role,
  className,
}: {
  number: NumberBadgeSource;
  size?: "xs" | "sm";
  showRole?: boolean;
  role?: ClientEffectiveNumberRole | null;
  className?: string;
}) {
  const t = useTranslations("Numbers");
  const palette = numberColorClass(number.color);
  const label = numberDisplayName(number);

  return (
    <span
      className={cn(
        "inline-flex min-w-0 max-w-full items-center gap-1.5 rounded-full border font-medium",
        palette.badge,
        size === "xs" ? "px-1.5 py-0.5 text-[10px]" : "px-2 py-0.5 text-xs",
        className,
      )}
    >
      <span
        className={cn(
          "shrink-0 rounded-full",
          palette.dot,
          size === "xs" ? "size-1.5" : "size-2",
        )}
      />
      <span className="truncate">{label}</span>
      {showRole && role ? (
        <span className="shrink-0 opacity-75">· {t(`roles.${role}`)}</span>
      ) : null}
    </span>
  );
}
