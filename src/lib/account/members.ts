import { asc, eq } from "drizzle-orm";
import type { Db } from "@/db";
import { profiles, whatsappNumberMembers } from "@/db/schema";
import { isAccountRole } from "@/lib/auth/roles";
import type { AccountMember, NumberRole } from "@/types";

/**
 * Query all members of `accountId` from Postgres via Drizzle.
 * Sensitive fields (`email`) are included only when `canSeeEmails` is true
 * (admin+); agents and viewers see name + avatar + role + joined date only.
 */
export interface ListMembersOptions {
  /**
   * Numbers the caller can see. `null`/`undefined` = admin view (everyone,
   * all grants). Otherwise members are limited to people who share one of
   * these numbers (plus owners/admins and the caller), and each member's
   * `number_access` is cut down to these numbers.
   */
  visibleConfigIds?: string[] | null;
  viewerUserId?: string;
}

export async function listAccountMembers(
  db: Db,
  accountId: string,
  canSeeEmails: boolean,
  opts: ListMembersOptions = {},
): Promise<AccountMember[]> {
  const [rows, grantRows] = await Promise.all([
    db
      .select({
        profileId: profiles.id,
        userId: profiles.userId,
        fullName: profiles.fullName,
        email: profiles.email,
        avatarUrl: profiles.avatarUrl,
        accountRole: profiles.accountRole,
        createdAt: profiles.createdAt,
      })
      .from(profiles)
      .where(eq(profiles.accountId, accountId))
      .orderBy(asc(profiles.createdAt)),
    db
      .select({
        userId: whatsappNumberMembers.userId,
        configId: whatsappNumberMembers.whatsappConfigId,
        role: whatsappNumberMembers.role,
      })
      .from(whatsappNumberMembers)
      .where(eq(whatsappNumberMembers.accountId, accountId)),
  ]);

  const visible = opts.visibleConfigIds ? new Set(opts.visibleConfigIds) : null;
  const grantsByUser = new Map<string, { whatsapp_config_id: string; role: NumberRole }[]>();
  for (const g of grantRows) {
    if (visible && !visible.has(g.configId)) continue;
    const list = grantsByUser.get(g.userId) ?? [];
    list.push({ whatsapp_config_id: g.configId, role: g.role });
    grantsByUser.set(g.userId, list);
  }

  return rows.flatMap((row) => {
    if (!isAccountRole(row.accountRole)) return [];
    const isAdminRole = row.accountRole === "owner" || row.accountRole === "admin";
    const numberAccess = isAdminRole ? [] : (grantsByUser.get(row.userId) ?? []);
    if (
      visible &&
      !isAdminRole &&
      row.userId !== opts.viewerUserId &&
      numberAccess.length === 0
    ) {
      return []; // shares no number with the caller
    }
    return [
      {
        id: row.profileId,
        user_id: row.userId,
        full_name: row.fullName ?? "",
        email: canSeeEmails ? row.email : null,
        avatar_url: row.avatarUrl ?? null,
        role: row.accountRole,
        workspace_role: isAdminRole
          ? (row.accountRole as "owner" | "admin")
          : ("member" as const),
        number_access: numberAccess,
        joined_at: row.createdAt ? row.createdAt.toISOString() : new Date(0).toISOString(),
      },
    ];
  });
}

/**
 * Fetch the current account's members from the API (which applies the
 * email-visibility rules — agents/viewers don't see emails). Best-effort:
 * returns `[]` on any error so callers can fall back to a queue-only /
 * raw-id picker.
 *
 * Client-side only (uses `fetch` against the relative API route).
 */
export async function fetchAccountMembers(): Promise<AccountMember[]> {
  try {
    const res = await fetch("/api/account/members", { cache: "no-store" });
    if (!res.ok) return [];
    const json = (await res.json()) as { members?: AccountMember[] };
    return json.members ?? [];
  } catch {
    return [];
  }
}

/** Display label for a member: full name -> email -> raw id. */
export function memberLabel(m: AccountMember): string {
  return m.full_name || m.email || m.user_id;
}
