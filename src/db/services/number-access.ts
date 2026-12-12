import { and, eq, sql } from "drizzle-orm";
import type { Db } from "@/db";
import { profiles, whatsappConfig, whatsappNumberMembers } from "@/db/schema";
import { deriveMemberAccountRole, type NumberGrantInput } from "@/lib/account/member-create";
import { hasMinNumberRole, type NumberRole } from "@/lib/auth/number-access";
import { publishRealtimeEvent } from "@/lib/realtime/publish";

type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];
export type DbOrTx = Db | Tx;

export interface NumberGrant {
  whatsappConfigId: string;
  role: NumberRole;
}

export async function listGrantsForUser(
  db: DbOrTx,
  accountId: string,
  userId: string,
): Promise<NumberGrant[]> {
  return db
    .select({
      whatsappConfigId: whatsappNumberMembers.whatsappConfigId,
      role: whatsappNumberMembers.role,
    })
    .from(whatsappNumberMembers)
    .where(
      and(
        eq(whatsappNumberMembers.accountId, accountId),
        eq(whatsappNumberMembers.userId, userId),
      ),
    );
}

export async function listGrantsForNumber(
  db: DbOrTx,
  accountId: string,
  configId: string,
): Promise<{ userId: string; role: NumberRole }[]> {
  return db
    .select({
      userId: whatsappNumberMembers.userId,
      role: whatsappNumberMembers.role,
    })
    .from(whatsappNumberMembers)
    .where(
      and(
        eq(whatsappNumberMembers.accountId, accountId),
        eq(whatsappNumberMembers.whatsappConfigId, configId),
      ),
    );
}

/**
 * Keep a Member's stored `account_role` consistent with their grants:
 * `agent` when they hold any agent/manager grant, else `viewer`. Owners and
 * admins are never touched.
 */
export async function syncMemberAccountRole(
  db: DbOrTx,
  accountId: string,
  userId: string,
): Promise<void> {
  const [profile] = await db
    .select({ accountRole: profiles.accountRole })
    .from(profiles)
    .where(and(eq(profiles.userId, userId), eq(profiles.accountId, accountId)))
    .limit(1);
  if (!profile) return;
  if (profile.accountRole === "owner" || profile.accountRole === "admin") return;
  const grants = await listGrantsForUser(db, accountId, userId);
  const derived = deriveMemberAccountRole(grants);
  if (derived !== profile.accountRole) {
    await db
      .update(profiles)
      .set({ accountRole: derived })
      .where(and(eq(profiles.userId, userId), eq(profiles.accountId, accountId)));
  }
}

/** Tell the user's open tabs their number access changed. */
export function notifyAccessChanged(accountId: string, userId: string): void {
  publishRealtimeEvent(accountId, {
    table: "number_access",
    eventType: "UPDATE",
    new: { user_id: userId },
    old: {},
    targetUserId: userId,
  });
}

/** Replace all of a user's grants in one transaction. */
export async function replaceUserGrants(
  db: Db,
  accountId: string,
  userId: string,
  grants: readonly NumberGrantInput[],
): Promise<void> {
  await db.transaction(async (tx) => {
    await tx
      .delete(whatsappNumberMembers)
      .where(
        and(
          eq(whatsappNumberMembers.accountId, accountId),
          eq(whatsappNumberMembers.userId, userId),
        ),
      );
    if (grants.length > 0) {
      await tx.insert(whatsappNumberMembers).values(
        grants.map((g) => ({
          accountId,
          whatsappConfigId: g.whatsappConfigId,
          userId,
          role: g.role,
        })),
      );
    }
    await syncMemberAccountRole(tx, accountId, userId);
  });
  notifyAccessChanged(accountId, userId);
}

export async function upsertNumberGrant(
  db: Db,
  accountId: string,
  configId: string,
  userId: string,
  role: NumberRole,
): Promise<void> {
  await db.transaction(async (tx) => {
    await tx
      .insert(whatsappNumberMembers)
      .values({ accountId, whatsappConfigId: configId, userId, role })
      .onConflictDoUpdate({
        target: [
          whatsappNumberMembers.whatsappConfigId,
          whatsappNumberMembers.userId,
        ],
        set: { role, updatedAt: sql`NOW()` },
      });
    await syncMemberAccountRole(tx, accountId, userId);
  });
  notifyAccessChanged(accountId, userId);
}

export async function removeNumberGrant(
  db: Db,
  accountId: string,
  configId: string,
  userId: string,
): Promise<void> {
  await db.transaction(async (tx) => {
    await tx
      .delete(whatsappNumberMembers)
      .where(
        and(
          eq(whatsappNumberMembers.accountId, accountId),
          eq(whatsappNumberMembers.whatsappConfigId, configId),
          eq(whatsappNumberMembers.userId, userId),
        ),
      );
    await syncMemberAccountRole(tx, accountId, userId);
  });
  notifyAccessChanged(accountId, userId);
}

/** Used when a member leaves / is removed from an account. */
export async function deleteAllGrantsForUserInAccount(
  db: DbOrTx,
  accountId: string,
  userId: string,
): Promise<void> {
  await db
    .delete(whatsappNumberMembers)
    .where(
      and(
        eq(whatsappNumberMembers.accountId, accountId),
        eq(whatsappNumberMembers.userId, userId),
      ),
    );
}

/**
 * Can `userId` act (at least `min`) on `configId` (null = workspace default)?
 * Owners/admins always can; members need a matching grant.
 */
export async function userHasNumberRole(
  db: DbOrTx,
  accountId: string,
  userId: string,
  configId: string | null,
  min: NumberRole,
): Promise<boolean> {
  const [profile] = await db
    .select({ accountRole: profiles.accountRole })
    .from(profiles)
    .where(and(eq(profiles.userId, userId), eq(profiles.accountId, accountId)))
    .limit(1);
  if (!profile) return false;
  if (profile.accountRole === "owner" || profile.accountRole === "admin") {
    return true;
  }
  let target = configId;
  if (!target) {
    const [def] = await db
      .select({ id: whatsappConfig.id })
      .from(whatsappConfig)
      .where(
        and(
          eq(whatsappConfig.accountId, accountId),
          eq(whatsappConfig.isDefault, true),
        ),
      )
      .limit(1);
    target = def?.id ?? null;
  }
  if (!target) return false;
  const [grant] = await db
    .select({ role: whatsappNumberMembers.role })
    .from(whatsappNumberMembers)
    .where(
      and(
        eq(whatsappNumberMembers.accountId, accountId),
        eq(whatsappNumberMembers.whatsappConfigId, target),
        eq(whatsappNumberMembers.userId, userId),
      ),
    )
    .limit(1);
  return hasMinNumberRole(grant?.role ?? null, min);
}

/**
 * Apply the number access an invitation carries to the user who just
 * joined. Old invitations (no preset) keep their previous meaning: the
 * invited role on every number. Admin invites need no grants.
 */
export async function applyInvitationNumberAccess(
  db: DbOrTx,
  accountId: string,
  userId: string,
  inv: { role: string; numberAccess: unknown },
): Promise<void> {
  if (inv.role === "admin") return;

  const configs = await db
    .select({ id: whatsappConfig.id })
    .from(whatsappConfig)
    .where(eq(whatsappConfig.accountId, accountId));
  const valid = new Set(configs.map((c) => c.id));

  const preset = (Array.isArray(inv.numberAccess) ? inv.numberAccess : []).flatMap(
    (g: { whatsapp_config_id?: unknown; role?: unknown }) =>
      typeof g?.whatsapp_config_id === "string" &&
      valid.has(g.whatsapp_config_id) &&
      (g.role === "manager" || g.role === "agent" || g.role === "viewer")
        ? [{ whatsappConfigId: g.whatsapp_config_id, role: g.role as NumberRole }]
        : [],
  );
  const grants =
    preset.length > 0
      ? preset
      : inv.role === "agent" || inv.role === "viewer"
        ? configs.map((c) => ({
            whatsappConfigId: c.id,
            role: inv.role as NumberRole,
          }))
        : [];

  if (grants.length > 0) {
    await db
      .insert(whatsappNumberMembers)
      .values(grants.map((g) => ({ accountId, userId, ...g })))
      .onConflictDoNothing();
  }
  await syncMemberAccountRole(db, accountId, userId);
}
