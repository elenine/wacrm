import { eq } from "drizzle-orm";
import type { Db } from "@/db";
import { whatsappNumberSettings } from "@/db/schema";
import { getT } from "@/lib/i18n/translate";
import { isNumberColor, type NumberColor } from "./colors";
import {
  isValidTimeZone,
  parseBusinessHours,
  parseClosedDates,
  type BusinessHours,
} from "./business-hours";

const t = getT("LibErrors.numbers");

export type AutoAssignMode = "off" | "round_robin" | "least_busy";
export type WelcomeMode = "none" | "message" | "flow";

export interface NumberSettings {
  color: NumberColor;
  avatarUrl: string | null;
  timezone: string;
  businessHoursEnabled: boolean;
  businessHours: BusinessHours | null;
  closedDates: string[];
  awayMessageEnabled: boolean;
  awayMessageText: string | null;
  autoAssignMode: AutoAssignMode;
  autoAssignEligibleUserIds: string[];
  autoAssignCursor: string | null;
  replyTargetMinutes: number | null;
  welcomeMode: WelcomeMode;
  welcomeMessageText: string | null;
  welcomeFlowId: string | null;
}

export const DEFAULT_NUMBER_SETTINGS: NumberSettings = {
  color: "violet",
  avatarUrl: null,
  timezone: "UTC",
  businessHoursEnabled: false,
  businessHours: null,
  closedDates: [],
  awayMessageEnabled: false,
  awayMessageText: null,
  autoAssignMode: "off",
  autoAssignEligibleUserIds: [],
  autoAssignCursor: null,
  replyTargetMinutes: null,
  welcomeMode: "none",
  welcomeMessageText: null,
  welcomeFlowId: null,
};

type SettingsRow = typeof whatsappNumberSettings.$inferSelect;

export function rowToSettings(row: SettingsRow): NumberSettings {
  const closed = parseClosedDates(row.closedDates);
  const hours = row.businessHours ? parseBusinessHours(row.businessHours) : null;
  return {
    color: isNumberColor(row.color) ? row.color : "violet",
    avatarUrl: row.avatarUrl ?? null,
    timezone: row.timezone,
    businessHoursEnabled: row.businessHoursEnabled,
    businessHours: hours && hours.ok ? hours.value : null,
    closedDates: closed.ok ? closed.value : [],
    awayMessageEnabled: row.awayMessageEnabled,
    awayMessageText: row.awayMessageText ?? null,
    autoAssignMode: (["off", "round_robin", "least_busy"] as const).includes(
      row.autoAssignMode as AutoAssignMode,
    )
      ? (row.autoAssignMode as AutoAssignMode)
      : "off",
    autoAssignEligibleUserIds: row.autoAssignEligibleUserIds ?? [],
    autoAssignCursor: row.autoAssignCursor ?? null,
    replyTargetMinutes: row.replyTargetMinutes ?? null,
    welcomeMode: (["none", "message", "flow"] as const).includes(
      row.welcomeMode as WelcomeMode,
    )
      ? (row.welcomeMode as WelcomeMode)
      : "none",
    welcomeMessageText: row.welcomeMessageText ?? null,
    welcomeFlowId: row.welcomeFlowId ?? null,
  };
}

/** Settings for one number; defaults when no row exists yet. */
export async function loadNumberSettings(
  db: Db,
  configId: string,
): Promise<NumberSettings> {
  const [row] = await db
    .select()
    .from(whatsappNumberSettings)
    .where(eq(whatsappNumberSettings.whatsappConfigId, configId))
    .limit(1);
  return row ? rowToSettings(row) : { ...DEFAULT_NUMBER_SETTINGS };
}

/** snake_case view for API responses. */
export function serializeNumberSettings(s: NumberSettings) {
  return {
    color: s.color,
    avatar_url: s.avatarUrl,
    timezone: s.timezone,
    business_hours_enabled: s.businessHoursEnabled,
    business_hours: s.businessHours ?? {},
    closed_dates: s.closedDates,
    away_message_enabled: s.awayMessageEnabled,
    away_message_text: s.awayMessageText,
    auto_assign_mode: s.autoAssignMode,
    auto_assign_eligible_user_ids: s.autoAssignEligibleUserIds,
    reply_target_minutes: s.replyTargetMinutes,
    welcome_mode: s.welcomeMode,
    welcome_message_text: s.welcomeMessageText,
    welcome_flow_id: s.welcomeFlowId,
  };
}

export type SettingsPatch = Partial<typeof whatsappNumberSettings.$inferInsert>;

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_TEXT = 1000;

function fail(detail: string): { ok: false; error: string } {
  return { ok: false, error: t("settingsInvalid", { detail }) };
}

/**
 * Validate a PUT body (snake_case) into a DB patch. Only keys that are
 * present are touched. Never throws.
 */
export function parseNumberSettingsPatch(
  body: Record<string, unknown>,
): { ok: true; patch: SettingsPatch } | { ok: false; error: string } {
  const patch: SettingsPatch = {};

  if ("color" in body) {
    if (!isNumberColor(body.color)) return fail("color");
    patch.color = body.color;
  }
  if ("avatar_url" in body) {
    const v = body.avatar_url;
    if (
      v !== null &&
      (typeof v !== "string" ||
        v.length > 2048 ||
        (v !== "" && !/^(https:\/\/|\/(?!\/))/.test(v)))
    ) {
      return fail("avatar_url");
    }
    patch.avatarUrl = v === "" ? null : (v as string | null);
  }
  if ("timezone" in body) {
    if (!isValidTimeZone(body.timezone)) return fail("timezone");
    patch.timezone = body.timezone;
  }
  if ("business_hours_enabled" in body) {
    if (typeof body.business_hours_enabled !== "boolean") {
      return fail("business_hours_enabled");
    }
    patch.businessHoursEnabled = body.business_hours_enabled;
  }
  if ("business_hours" in body) {
    const r = parseBusinessHours(body.business_hours);
    if (!r.ok) return fail(r.error);
    patch.businessHours = r.value;
  }
  if ("closed_dates" in body) {
    const r = parseClosedDates(body.closed_dates);
    if (!r.ok) return fail(r.error);
    patch.closedDates = r.value;
  }
  if ("away_message_enabled" in body) {
    if (typeof body.away_message_enabled !== "boolean") {
      return fail("away_message_enabled");
    }
    patch.awayMessageEnabled = body.away_message_enabled;
  }
  if ("away_message_text" in body) {
    const v = body.away_message_text;
    if (v !== null && (typeof v !== "string" || v.length > MAX_TEXT)) {
      return fail("away_message_text");
    }
    patch.awayMessageText = typeof v === "string" && v.trim() ? v : null;
  }
  if ("auto_assign_mode" in body) {
    if (!["off", "round_robin", "least_busy"].includes(String(body.auto_assign_mode))) {
      return fail("auto_assign_mode");
    }
    patch.autoAssignMode = body.auto_assign_mode as AutoAssignMode;
  }
  if ("auto_assign_eligible_user_ids" in body) {
    const v = body.auto_assign_eligible_user_ids;
    if (
      !Array.isArray(v) ||
      v.length > 200 ||
      v.some((x) => typeof x !== "string" || !UUID_RE.test(x))
    ) {
      return fail("auto_assign_eligible_user_ids");
    }
    patch.autoAssignEligibleUserIds = [...new Set(v as string[])];
  }
  if ("reply_target_minutes" in body) {
    const v = body.reply_target_minutes;
    if (v !== null && (!Number.isInteger(v) || (v as number) < 1 || (v as number) > 1440)) {
      return fail("reply_target_minutes");
    }
    patch.replyTargetMinutes = v as number | null;
  }
  if ("welcome_mode" in body) {
    if (!["none", "message", "flow"].includes(String(body.welcome_mode))) {
      return fail("welcome_mode");
    }
    patch.welcomeMode = body.welcome_mode as WelcomeMode;
  }
  if ("welcome_message_text" in body) {
    const v = body.welcome_message_text;
    if (v !== null && (typeof v !== "string" || v.length > MAX_TEXT)) {
      return fail("welcome_message_text");
    }
    patch.welcomeMessageText = typeof v === "string" && v.trim() ? v : null;
  }
  if ("welcome_flow_id" in body) {
    const v = body.welcome_flow_id;
    if (v !== null && (typeof v !== "string" || !UUID_RE.test(v))) {
      return fail("welcome_flow_id");
    }
    patch.welcomeFlowId = v as string | null;
  }
  return { ok: true, patch };
}
