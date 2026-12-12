import { and, eq, inArray, isNull, or, sql } from "drizzle-orm";
import {
  conversations,
  whatsappConfig,
  whatsappNumberSettings,
} from "@/db/schema";
import type { AccountContext } from "@/lib/auth/account";
import {
  allowedConfigIds,
  loadNumberAccess,
  type EffectiveNumberRole,
} from "@/lib/auth/number-access";
import { sortWhatsAppConfigs } from "@/lib/whatsapp/config-lookup";
import { isOpenAt } from "./business-hours";
import { rowToSettings } from "./settings";

export interface NumberSummary {
  id: string;
  label: string | null;
  display_phone_number: string | null;
  verified_name: string | null;
  status: string;
  is_default: boolean;
  color: string;
  avatar_url: string | null;
  my_role: EffectiveNumberRole;
  business_hours_enabled: boolean;
  open_now: boolean;
  reply_target_minutes: number | null;
  unread_count?: number;
}

/**
 * The numbers the caller can see, default-first. Used by the sidebar
 * switcher, `/api/auth/me` and the pickers ("Send from", "Runs on", …).
 */
export async function listNumberSummaries(
  ctx: AccountContext,
  opts: { withUnread?: boolean } = {},
): Promise<NumberSummary[]> {
  const access = await loadNumberAccess(ctx);
  const ids = allowedConfigIds(access);
  if (ids.length === 0) return [];

  const [configs, settingsRows] = await Promise.all([
    ctx.db
      .select()
      .from(whatsappConfig)
      .where(
        and(
          eq(whatsappConfig.accountId, ctx.accountId),
          inArray(whatsappConfig.id, ids),
        ),
      ),
    ctx.db
      .select()
      .from(whatsappNumberSettings)
      .where(inArray(whatsappNumberSettings.whatsappConfigId, ids)),
  ]);
  const settingsById = new Map(
    settingsRows.map((r) => [r.whatsappConfigId, rowToSettings(r)]),
  );

  const unreadById = new Map<string, number>();
  if (opts.withUnread) {
    const includeNull =
      access.defaultConfigId !== null && ids.includes(access.defaultConfigId);
    const rows = await ctx.db
      .select({
        id: conversations.whatsappConfigId,
        n: sql<number>`COALESCE(SUM(${conversations.unreadCount}), 0)::int`,
      })
      .from(conversations)
      .where(
        and(
          eq(conversations.accountId, ctx.accountId),
          includeNull
            ? or(
                inArray(conversations.whatsappConfigId, ids),
                isNull(conversations.whatsappConfigId),
              )
            : inArray(conversations.whatsappConfigId, ids),
        ),
      )
      .groupBy(conversations.whatsappConfigId);
    for (const r of rows) {
      const key = r.id ?? access.defaultConfigId;
      if (key) unreadById.set(key, (unreadById.get(key) ?? 0) + r.n);
    }
  }

  const now = new Date();
  const sorted = sortWhatsAppConfigs(
    configs.map((c) => ({
      id: c.id,
      is_default: c.isDefault,
      created_at: c.createdAt?.toISOString() ?? null,
      phone_number_id: c.phoneNumberId,
      row: c,
    })),
  );

  return sorted.map(({ row: c }) => {
    const s = settingsById.get(c.id);
    return {
      id: c.id,
      label: c.label ?? null,
      display_phone_number: c.displayPhoneNumber ?? null,
      verified_name: c.verifiedName ?? null,
      status: c.status,
      is_default: c.isDefault,
      color: s?.color ?? "violet",
      avatar_url: s?.avatarUrl ?? null,
      my_role: access.roles.get(c.id) as EffectiveNumberRole,
      business_hours_enabled: s?.businessHoursEnabled ?? false,
      open_now: s
        ? isOpenAt(
            {
              timezone: s.timezone,
              businessHoursEnabled: s.businessHoursEnabled,
              businessHours: s.businessHours,
              closedDates: s.closedDates,
            },
            now,
          )
        : true,
      reply_target_minutes: s?.replyTargetMinutes ?? null,
      ...(opts.withUnread ? { unread_count: unreadById.get(c.id) ?? 0 } : {}),
    };
  });
}
