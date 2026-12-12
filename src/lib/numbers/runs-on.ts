import { DbServiceError } from "@/db/services/errors";
import { getT } from "@/lib/i18n/translate";
import { ForbiddenError } from "@/lib/auth/account";
import { hasMinNumberRole, type NumberAccess } from "@/lib/auth/number-access";

const t = getT("LibErrors.numbers");

export interface RunsOnRow {
  applies_to_all_numbers?: boolean | null;
  whatsapp_config_ids?: readonly string[] | null;
}

/**
 * Does a flow / automation run for a conversation on `configId`?
 * A conversation without a number belongs to the default number.
 * Rows that predate the feature (undefined flags) run everywhere.
 */
export function runsOnNumber(
  row: RunsOnRow,
  configId: string | null | undefined,
  defaultConfigId?: string | null,
): boolean {
  if (row.applies_to_all_numbers !== false) return true;
  const effective = configId ?? defaultConfigId ?? null;
  if (!effective) return false;
  return (row.whatsapp_config_ids ?? []).includes(effective);
}

export interface RunsOnInput {
  applies_to_all_numbers?: unknown;
  whatsapp_config_ids?: unknown;
}

export interface RunsOnValue {
  appliesToAllNumbers: boolean;
  whatsappConfigIds: string[];
}

/**
 * Validate + normalise the "Runs on" selection a caller submitted.
 *  - Admins may pick "all numbers" or any set of the workspace's numbers.
 *  - Everyone else must pick explicit numbers they manage.
 *  - When the caller sent nothing, `fallbackIds` (numbers in the current
 *    scope) are used for non-admins and "all numbers" for admins.
 */
export function validateRunsOn(
  access: NumberAccess,
  input: RunsOnInput,
  opts: { fallbackIds?: readonly string[] } = {},
): RunsOnValue {
  const provided =
    input.applies_to_all_numbers !== undefined ||
    input.whatsapp_config_ids !== undefined;

  let all: boolean;
  let ids: string[] = [];

  if (!provided) {
    if (access.isAdmin) return { appliesToAllNumbers: true, whatsappConfigIds: [] };
    all = false;
    ids = [...(opts.fallbackIds ?? [])];
  } else {
    all = input.applies_to_all_numbers === true;
    if (input.whatsapp_config_ids !== undefined) {
      if (
        !Array.isArray(input.whatsapp_config_ids) ||
        input.whatsapp_config_ids.some((v) => typeof v !== "string")
      ) {
        throw new DbServiceError(400, "invalid_runs_on", t("runsOnInvalid"));
      }
      ids = [...new Set(input.whatsapp_config_ids as string[])];
    }
  }

  if (all) {
    if (!access.isAdmin) {
      throw new ForbiddenError(t("runsOnAllNeedsAdmin"));
    }
    return { appliesToAllNumbers: true, whatsappConfigIds: [] };
  }

  if (ids.length === 0) {
    throw new DbServiceError(400, "invalid_runs_on", t("runsOnInvalid"));
  }
  const known = new Set(access.allConfigIds);
  if (ids.some((id) => !known.has(id))) {
    throw new DbServiceError(400, "invalid_runs_on", t("runsOnInvalid"));
  }
  if (!access.isAdmin) {
    const ok = ids.every((id) => hasMinNumberRole(access.roles.get(id), "manager"));
    if (!ok) throw new ForbiddenError(t("runsOnNeedsManager"));
  }
  return { appliesToAllNumbers: false, whatsappConfigIds: ids };
}

/** True when two scopes share at least one number (for conflict checks). */
export function scopesOverlap(
  a: RunsOnRow,
  b: RunsOnRow,
  allConfigIds: readonly string[],
): boolean {
  const ids = (r: RunsOnRow) =>
    r.applies_to_all_numbers !== false
      ? new Set(allConfigIds)
      : new Set(r.whatsapp_config_ids ?? []);
  const sa = ids(a);
  for (const id of ids(b)) if (sa.has(id)) return true;
  return false;
}

/** Can the caller see a flow/automation with this scope at all? */
export function canViewRunsOn(access: NumberAccess, row: RunsOnRow): boolean {
  if (access.isAdmin) return true;
  if (row.applies_to_all_numbers !== false) return access.roles.size > 0;
  return (row.whatsapp_config_ids ?? []).some((id) => access.roles.has(id));
}

/**
 * Can the caller edit / delete / (de)activate it? Admins always; others
 * need "manager" on EVERY number it runs on (workspace-wide = admin only).
 */
export function canEditRunsOn(access: NumberAccess, row: RunsOnRow): boolean {
  if (access.isAdmin) return true;
  if (row.applies_to_all_numbers !== false) return false;
  const ids = row.whatsapp_config_ids ?? [];
  return ids.length > 0 && ids.every((id) => hasMinNumberRole(access.roles.get(id), "manager"));
}

export function assertCanEditRunsOn(access: NumberAccess, row: RunsOnRow): void {
  if (!canEditRunsOn(access, row)) {
    throw new ForbiddenError(t("runsOnNeedsManager"));
  }
}

export interface KeywordFlowLike extends RunsOnRow {
  id: string;
  name: string;
  trigger_type: string;
  trigger_config: unknown;
}

export interface KeywordConflict {
  flow_id: string;
  name: string;
  keyword: string;
}

function keywordsOf(flow: KeywordFlowLike): string[] {
  if (flow.trigger_type !== "keyword") return [];
  const kws = (flow.trigger_config as { keywords?: unknown } | null)?.keywords;
  return Array.isArray(kws)
    ? kws.filter((k): k is string => typeof k === "string" && k.trim() !== "").map((k) => k.trim().toLowerCase())
    : [];
}

/**
 * Other flows that share a keyword with `target` on at least one number.
 * The same keyword on different numbers is NOT a conflict.
 */
export function findKeywordConflicts(
  target: KeywordFlowLike,
  others: readonly KeywordFlowLike[],
  allConfigIds: readonly string[],
): KeywordConflict[] {
  const mine = new Set(keywordsOf(target));
  if (mine.size === 0) return [];
  const out: KeywordConflict[] = [];
  for (const other of others) {
    if (other.id === target.id) continue;
    if (!scopesOverlap(target, other, allConfigIds)) continue;
    const shared = keywordsOf(other).find((k) => mine.has(k));
    if (shared) out.push({ flow_id: other.id, name: other.name, keyword: shared });
  }
  return out;
}
