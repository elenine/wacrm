import { eq } from 'drizzle-orm';
import type { Db } from '@/db';
import { whatsappConfig } from '@/db/schema';
import { serializeWhatsappConfig } from '@/db/serializers';
import type { WhatsAppAccountSummary, WhatsAppConfig } from '@/types';

export const WHATSAPP_ACCOUNT_SUMMARY_SELECT =
  'id, label, display_phone_number, verified_name, phone_number_id, waba_id, status, is_default, created_at';

export interface WhatsAppConfigLike {
  id?: string;
  label?: string | null;
  verified_name?: string | null;
  display_phone_number?: string | null;
  phone_number_id: string;
  waba_id?: string | null;
  status?: string | null;
  is_default?: boolean | null;
  created_at?: string | null;
}

/**
 * Human-readable label for a workspace WhatsApp channel.
 * Prefers admin-assigned label -> Meta verified name -> formatted phone -> raw phone_number_id.
 */
export function formatWhatsAppAccountLabel(
  config: Pick<
    WhatsAppAccountSummary,
    'label' | 'verified_name' | 'display_phone_number' | 'phone_number_id'
  >,
): string {
  return (
    config.label?.trim() ||
    config.verified_name?.trim() ||
    config.display_phone_number?.trim() ||
    config.phone_number_id
  );
}

/**
 * Deterministic ordering for workspace WhatsApp configs:
 * default first, then oldest created_at, then id.
 */
export function sortWhatsAppConfigs<T extends WhatsAppConfigLike>(rows: T[]): T[] {
  return rows.slice().sort((a, b) => {
    const aDef = a.is_default ? 1 : 0;
    const bDef = b.is_default ? 1 : 0;
    if (aDef !== bDef) return bDef - aDef;

    const aTime = a.created_at ?? '';
    const bTime = b.created_at ?? '';
    if (aTime !== bTime) return aTime.localeCompare(bTime);

    return (a.id ?? '').localeCompare(b.id ?? '');
  });
}

/**
 * Fetch all `whatsapp_config` rows for an account, sorted default-first.
 */
export async function listWhatsAppConfigs<T extends WhatsAppConfigLike = WhatsAppConfig>(
  db: Db,
  accountId: string,
  _select?: string,
): Promise<{ configs: T[]; error: { message: string } | null }> {
  try {
    const rows = await db
      .select()
      .from(whatsappConfig)
      .where(eq(whatsappConfig.accountId, accountId));

    const serialized = rows.map(serializeWhatsappConfig) as unknown as T[];
    return {
      configs: sortWhatsAppConfigs(serialized),
      error: null,
    };
  } catch (err) {
    return {
      configs: [],
      error: { message: err instanceof Error ? err.message : String(err) },
    };
  }
}

export interface ResolveWhatsAppConfigOptions {
  /** Target specific whatsapp_config.id (e.g. conversation.whatsapp_config_id). */
  configId?: string | null;
  /** Target a config belonging to a specific WABA id. */
  wabaId?: string | null;
  /**
   * When true and configId or wabaId is supplied, do NOT fall back to the
   * workspace default if no matching row exists (returns null instead).
   */
  strict?: boolean;
  select?: string;
}

/**
 * Resolve the right `whatsapp_config` row for an account, safely handling
 * 0, 1, or N rows without calling `.single()` / `.maybeSingle()`.
 */
export async function resolveWhatsAppConfig<T extends WhatsAppConfigLike = WhatsAppConfig>(
  db: Db,
  accountId: string,
  options: ResolveWhatsAppConfigOptions = {},
): Promise<{ config: T | null; configs: T[]; error: { message: string } | null }> {
  const { configs, error } = await listWhatsAppConfigs<T>(
    db,
    accountId,
    options.select,
  );

  if (error) {
    return { config: null, configs: [], error };
  }

  if (configs.length === 0) {
    return { config: null, configs: [], error: null };
  }

  if (options.configId) {
    const match = configs.find((c) => c.id === options.configId) ?? null;
    if (match) return { config: match, configs, error: null };
    if (options.strict) return { config: null, configs, error: null };
  }

  if (options.wabaId) {
    const wabaMatches = configs.filter((c) => c.waba_id === options.wabaId);
    if (wabaMatches.length > 0) {
      const connectedMatch =
        wabaMatches.find((c) => c.status === 'connected') ?? wabaMatches[0];
      return { config: connectedMatch, configs, error: null };
    }
    if (options.strict) return { config: null, configs, error: null };
  }

  return { config: configs[0] ?? null, configs, error: null };
}
