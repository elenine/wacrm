"use client";

import { useTranslations } from "use-intl";
import { NUMBER_COLORS, numberColorClass, type NumberColor } from "@/lib/numbers/colors";
import type { BusinessHours } from "@/lib/numbers/business-hours";
import type { ClientNumberRole } from "@/hooks/use-auth";
import { cn } from "@/lib/utils";

export interface NumberIdentityDto {
  id: string;
  label: string | null;
  display_phone_number: string | null;
  verified_name: string | null;
  status: string;
  is_default: boolean;
  language_picker_enabled: boolean;
  mirror_inbound_media: boolean;
  registered_at: string | null;
  last_registration_error: string | null;
}

export interface NumberSettingsDto {
  color: NumberColor;
  avatar_url: string | null;
  timezone: string;
  business_hours_enabled: boolean;
  business_hours: BusinessHours;
  closed_dates: string[];
  away_message_enabled: boolean;
  away_message_text: string | null;
  auto_assign_mode: "off" | "round_robin" | "least_busy";
  auto_assign_eligible_user_ids: string[];
  reply_target_minutes: number | null;
  welcome_mode: "none" | "message" | "flow";
  welcome_message_text: string | null;
  welcome_flow_id: string | null;
}

export interface NumberMemberDto {
  user_id: string;
  full_name: string;
  email: string | null;
  avatar_url: string | null;
  workspace_role: "owner" | "admin" | "member";
  role: "admin" | ClientNumberRole | null;
  locked: boolean;
}

export interface NumberInviteDto {
  id: string;
  label: string | null;
  role: string | null;
  expires_at: string;
}

export const COMMON_TIMEZONES: readonly string[] = (() => {
  const base = [
    "UTC",
    "Asia/Colombo",
    "Asia/Kolkata",
    "Asia/Singapore",
    "Asia/Dubai",
    "Asia/Tokyo",
    "Asia/Seoul",
    "Europe/London",
    "Europe/Berlin",
    "Europe/Madrid",
    "America/New_York",
    "America/Chicago",
    "America/Denver",
    "America/Los_Angeles",
    "America/Sao_Paulo",
    "Australia/Sydney",
  ];
  try {
    const supported = (
      Intl as unknown as { supportedValuesOf?: (key: string) => string[] }
    ).supportedValuesOf?.("timeZone");
    if (Array.isArray(supported) && supported.length > 0) {
      return [...new Set([...base, ...supported])];
    }
  } catch {
    // Fallback to curated list.
  }
  return base;
})();

export function ColorSwatchPicker({
  value,
  onChange,
}: {
  value: NumberColor;
  onChange: (next: NumberColor) => void;
}) {
  const t = useTranslations("Settings.numbers");
  return (
    <div className="flex flex-wrap gap-2" role="radiogroup" aria-label={t("colorLabel")}>
      {NUMBER_COLORS.map((c) => {
        const selected = value === c;
        const palette = numberColorClass(c);
        return (
          <button
            key={c}
            type="button"
            role="radio"
            aria-checked={selected}
            aria-label={c}
            onClick={() => onChange(c)}
            className={cn(
              "size-7 rounded-full transition-transform focus:outline-none",
              palette.dot,
              selected
                ? "scale-110 ring-2 ring-foreground ring-offset-2 ring-offset-background"
                : "opacity-75 hover:opacity-100",
            )}
          />
        );
      })}
    </div>
  );
}
