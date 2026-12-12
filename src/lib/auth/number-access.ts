import {
  and,
  eq,
  inArray,
  isNull,
  or,
  sql,
  type AnyColumn,
  type SQL,
} from "drizzle-orm";
import {
  broadcasts,
  contacts,
  conversations,
  deals,
  whatsappConfig,
  whatsappNumberMembers,
} from "@/db/schema";
import { DbServiceError } from "@/db/services/errors";
import { getT } from "@/lib/i18n/translate";
import { ForbiddenError, type AccountContext } from "./account";
import { hasMinRole, type AccountRole } from "./roles";

const t = getT("LibErrors.auth");

// ============================================================
// Per-number access control.
//
// Owner / Admin are workspace-wide and implicitly hold the top
// ("admin") role on every number. Everybody else (a "Member") only has
// what `whatsapp_number_members` grants them, per number:
//   viewer(1) < agent(2) < manager(3) < admin(4)
// ============================================================

export type NumberRole = "manager" | "agent" | "viewer";
export type EffectiveNumberRole = NumberRole | "admin";

export const NUMBER_ROLES: readonly NumberRole[] = [
  "viewer",
  "agent",
  "manager",
] as const;

export function numberRoleRank(role: EffectiveNumberRole): number {
  switch (role) {
    case "admin":
      return 4;
    case "manager":
      return 3;
    case "agent":
      return 2;
    case "viewer":
      return 1;
  }
}

export function hasMinNumberRole(
  role: EffectiveNumberRole | null | undefined,
  min: NumberRole,
): boolean {
  if (!role) return false;
  return numberRoleRank(role) >= numberRoleRank(min);
}

export function isNumberRole(value: unknown): value is NumberRole {
  return (
    typeof value === "string" && (NUMBER_ROLES as readonly string[]).includes(value)
  );
}

export interface NumberAccess {
  /** Owner / Admin: every number, always. */
  isAdmin: boolean;
  /** The workspace's default number (owner of "no number" conversations). */
  defaultConfigId: string | null;
  /** Every number of the workspace (used by admins). */
  allConfigIds: string[];
  /** Effective role per number the caller can see. */
  roles: Map<string, EffectiveNumberRole>;
}

export interface BuildNumberAccessInput {
  accountRole: AccountRole;
  configs: { id: string; isDefault: boolean }[];
  grants: { whatsappConfigId: string; role: NumberRole }[];
}

export function buildNumberAccess(input: BuildNumberAccessInput): NumberAccess {
  const isAdmin = hasMinRole(input.accountRole, "admin");
  const allConfigIds = input.configs.map((c) => c.id);
  const known = new Set(allConfigIds);
  const roles = new Map<string, EffectiveNumberRole>();
  if (isAdmin) {
    for (const id of allConfigIds) roles.set(id, "admin");
  } else {
    for (const g of input.grants) {
      if (!known.has(g.whatsappConfigId)) continue; // grant for a foreign/removed number
      roles.set(g.whatsappConfigId, g.role);
    }
  }
  const defaultConfigId =
    input.configs.find((c) => c.isDefault)?.id ?? allConfigIds[0] ?? null;
  return { isAdmin, defaultConfigId, allConfigIds, roles };
}

/** Numbers where the caller holds at least `min`. */
export function allowedConfigIds(
  access: NumberAccess,
  min: NumberRole = "viewer",
): string[] {
  const out: string[] = [];
  for (const [id, role] of access.roles) {
    if (hasMinNumberRole(role, min)) out.push(id);
  }
  return out;
}

/** Effective role on a number; `null` config means the workspace default. */
export function roleOnNumber(
  access: NumberAccess,
  configId: string | null | undefined,
): EffectiveNumberRole | null {
  const id = configId ?? access.defaultConfigId;
  if (!id) return null;
  return access.roles.get(id) ?? null;
}

/** Reads the sidebar scope the client sent (`?wa=`, legacy `?whatsappConfigId=`). */
export function readRequestedScope(request: Request): string | null {
  const url = new URL(request.url);
  const raw =
    url.searchParams.get("wa") ?? url.searchParams.get("whatsappConfigId");
  const value = raw?.trim();
  if (!value || value === "all") return null;
  return value;
}

export interface NumberScope {
  ids: string[];
  /** True when the client asked for "all my numbers". */
  all: boolean;
}

/**
 * Intersect the requested scope with what the caller may see. A specific
 * id the caller cannot access throws — the same error for "doesn't exist"
 * and "not yours" so nothing leaks.
 */
export function resolveScope(
  access: NumberAccess,
  requested: string | null,
): NumberScope {
  if (!requested) {
    return { ids: allowedConfigIds(access), all: true };
  }
  if (!access.roles.has(requested)) {
    throw new ForbiddenError(t("numberAccessDenied"));
  }
  return { ids: [requested], all: false };
}

/**
 * Drizzle predicate limiting `column` (a nullable `whatsapp_config_id`) to
 * the scope. `undefined` means "no filter" (admin looking at everything).
 * Rows without a number count as belonging to the default number.
 */
export function configFilterSql(
  column: AnyColumn,
  access: NumberAccess,
  scope: NumberScope,
): SQL | undefined {
  if (access.isAdmin && scope.all) return undefined;
  if (scope.ids.length === 0) return sql`false`;
  const includeNull =
    access.defaultConfigId !== null &&
    scope.ids.includes(access.defaultConfigId);
  const match = inArray(column, scope.ids);
  return includeNull ? or(match, isNull(column)) : match;
}

const accessCache = new WeakMap<object, Promise<NumberAccess>>();

/** Loads (and memoises per request context) the caller's number access. */
export function loadNumberAccess(ctx: AccountContext): Promise<NumberAccess> {
  const cached = accessCache.get(ctx);
  if (cached) return cached;
  const promise = (async () => {
    const configs = await ctx.db
      .select({ id: whatsappConfig.id, isDefault: whatsappConfig.isDefault })
      .from(whatsappConfig)
      .where(eq(whatsappConfig.accountId, ctx.accountId));
    const isAdmin = hasMinRole(ctx.role, "admin");
    const grants = isAdmin
      ? []
      : await ctx.db
          .select({
            whatsappConfigId: whatsappNumberMembers.whatsappConfigId,
            role: whatsappNumberMembers.role,
          })
          .from(whatsappNumberMembers)
          .where(
            and(
              eq(whatsappNumberMembers.accountId, ctx.accountId),
              eq(whatsappNumberMembers.userId, ctx.userId),
            ),
          );
    return buildNumberAccess({ accountRole: ctx.role, configs, grants });
  })();
  accessCache.set(ctx, promise);
  promise.catch(() => accessCache.delete(ctx));
  return promise;
}

/** 403 unless the caller holds at least `min` on `configId` (null → default). */
export async function requireNumberRole(
  ctx: AccountContext,
  configId: string | null | undefined,
  min: NumberRole,
): Promise<NumberAccess> {
  const access = await loadNumberAccess(ctx);
  if (!hasMinNumberRole(roleOnNumber(access, configId), min)) {
    throw new ForbiddenError(t("numberAccessDenied"));
  }
  return access;
}

/**
 * Resolve a conversation the caller may touch. 404 when it is not in the
 * account or its number isn't visible to the caller (so existence never
 * leaks); 403 when visible but the role is below `min`.
 */
export async function requireConversationAccess(
  ctx: AccountContext,
  conversationId: string,
  min: NumberRole,
): Promise<{
  access: NumberAccess;
  whatsappConfigId: string | null;
  contactId: string;
}> {
  let row: { whatsappConfigId: string | null; contactId: string } | undefined;
  try {
    [row] = await ctx.db
      .select({
        whatsappConfigId: conversations.whatsappConfigId,
        contactId: conversations.contactId,
      })
      .from(conversations)
      .where(
        and(
          eq(conversations.id, conversationId),
          eq(conversations.accountId, ctx.accountId),
        ),
      )
      .limit(1);
  } catch {
    // Malformed uuid etc. — indistinguishable from "not found".
    row = undefined;
  }
  const access = await loadNumberAccess(ctx);
  const role = row ? roleOnNumber(access, row.whatsappConfigId) : null;
  if (!row || !role) {
    throw new DbServiceError(404, "not_found", t("conversationNotFound"));
  }
  if (!hasMinNumberRole(role, min)) {
    throw new ForbiddenError(t("numberAccessDenied"));
  }
  return {
    access,
    whatsappConfigId: row.whatsappConfigId,
    contactId: row.contactId,
  };
}

interface ContactRefs {
  id: SQL;
  accountId: SQL;
  userId: SQL;
}

const TABLE_REFS: ContactRefs = {
  id: sql`${contacts.id}`,
  accountId: sql`${contacts.accountId}`,
  userId: sql`${contacts.userId}`,
};

function aliasRefs(alias: string): ContactRefs {
  return {
    id: sql.raw(`${alias}.id`),
    accountId: sql.raw(`${alias}.account_id`),
    userId: sql.raw(`${alias}.user_id`),
  };
}

function uuidArray(ids: readonly string[]): SQL {
  return ids.length === 0
    ? sql`ARRAY[]::uuid[]`
    : sql`ARRAY[${sql.join(
        ids.map((id) => sql`${id}::uuid`),
        sql`, `,
      )}]::uuid[]`;
}

function contactVisibilityFor(
  access: NumberAccess,
  userId: string,
  ref: ContactRefs,
): SQL | undefined {
  if (access.isAdmin) return undefined;
  const ids = allowedConfigIds(access);
  const own = sql`${ref.userId} = ${userId}::uuid`;
  if (ids.length === 0) return sql`(${own})`;
  const includeNull =
    access.defaultConfigId !== null && ids.includes(access.defaultConfigId);
  const nullClause = includeNull ? sql` OR cv.whatsapp_config_id IS NULL` : sql``;
  return sql`(${own} OR EXISTS (
    SELECT 1 FROM ${conversations} cv
    WHERE cv.contact_id = ${ref.id}
      AND cv.account_id = ${ref.accountId}
      AND (cv.whatsapp_config_id = ANY(${uuidArray(ids)})${nullClause})
  ))`;
}

/**
 * Contacts a caller may see: everything for admins; for members, contacts
 * with a conversation on one of their numbers (null → default number) or
 * that they created themselves. Returns `undefined` for "no filter".
 */
export function contactVisibilitySql(
  access: NumberAccess,
  userId: string,
): SQL | undefined {
  return contactVisibilityFor(access, userId, TABLE_REFS);
}

/** Same as `contactVisibilitySql` for raw SQL where contacts has an alias. */
export function contactVisibilityAliasSql(
  access: NumberAccess,
  userId: string,
  alias: string,
): SQL | undefined {
  return contactVisibilityFor(access, userId, aliasRefs(alias));
}

/**
 * Contacts a caller may DELETE: admins any; members only contacts they can
 * see whose every conversation is on a number where they are agent+ (a
 * delete cascades to all of the contact's conversations).
 */
export function contactDeletableSql(
  access: NumberAccess,
  userId: string,
): SQL | undefined {
  const visible = contactVisibilityFor(access, userId, TABLE_REFS);
  if (!visible) return undefined;
  const writable = allowedConfigIds(access, "agent");
  const def = access.defaultConfigId
    ? sql`${access.defaultConfigId}::uuid`
    : sql`NULL::uuid`;
  return sql`(${visible} AND NOT EXISTS (
    SELECT 1 FROM ${conversations} ch
    WHERE ch.contact_id = ${TABLE_REFS.id}
      AND ch.account_id = ${TABLE_REFS.accountId}
      AND (COALESCE(ch.whatsapp_config_id, ${def}) = ANY(${uuidArray(writable)})) IS NOT TRUE
  ))`;
}

/**
 * 404 unless the caller may see this contact (members: only contacts with a
 * conversation on one of their numbers, or ones they created).
 */
export async function assertContactVisible(
  ctx: AccountContext,
  contactId: string,
): Promise<void> {
  // Malformed ids are left for the route's own 400 validation.
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(contactId)) {
    return;
  }
  const access = await loadNumberAccess(ctx);
  const visibility = contactVisibilitySql(access, ctx.userId);
  if (!visibility) return; // admins: existing per-route checks apply
  let found = false;
  try {
    const [row] = await ctx.db
      .select({ id: contacts.id })
      .from(contacts)
      .where(
        and(
          eq(contacts.id, contactId),
          eq(contacts.accountId, ctx.accountId),
          visibility,
        ),
      )
      .limit(1);
    found = !!row;
  } catch {
    found = false;
  }
  if (!found) {
    throw new DbServiceError(404, "not_found", "Contact not found");
  }
}

/**
 * 404 unless the caller may see this deal: admins any; members the deals
 * they created or whose contact they can see.
 */
export async function assertDealVisible(
  ctx: AccountContext,
  dealId: string,
): Promise<void> {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(dealId)) {
    return;
  }
  const access = await loadNumberAccess(ctx);
  if (access.isAdmin) return;
  const [deal] = await ctx.db
    .select({ userId: deals.userId, contactId: deals.contactId })
    .from(deals)
    .where(and(eq(deals.id, dealId), eq(deals.accountId, ctx.accountId)))
    .limit(1);
  if (deal && deal.userId === ctx.userId) return;
  if (deal?.contactId) {
    await assertContactVisible(ctx, deal.contactId);
    return;
  }
  throw new DbServiceError(404, "not_found", "Deal not found");
}

/**
 * A broadcast belongs to the number it is sent from. Unknown ids are left to
 * the route's own 404; known ones the caller cannot see are also 404, and
 * visible ones below `min` are 403.
 */
export async function requireBroadcastAccess(
  ctx: AccountContext,
  broadcastId: string,
  min: NumberRole,
): Promise<void> {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(broadcastId)) {
    return;
  }
  const [row] = await ctx.db
    .select({ whatsappConfigId: broadcasts.whatsappConfigId })
    .from(broadcasts)
    .where(
      and(eq(broadcasts.id, broadcastId), eq(broadcasts.accountId, ctx.accountId)),
    )
    .limit(1);
  if (!row) return;
  const access = await loadNumberAccess(ctx);
  const role = roleOnNumber(access, row.whatsappConfigId);
  if (!role) throw new DbServiceError(404, "not_found", "Broadcast not found");
  if (!hasMinNumberRole(role, min)) {
    throw new ForbiddenError(t("numberAccessDenied"));
  }
}
