import { asc, eq } from "drizzle-orm";
import type { Db } from "@/db";
import { profiles } from "@/db/schema";
import { isAccountRole } from "@/lib/auth/roles";
import type { AccountMember } from "@/types";

/**
 * Query all members of `accountId` from Postgres via Drizzle.
 * Sensitive fields (`email`) are included only when `canSeeEmails` is true
 * (admin+); agents and viewers see name + avatar + role + joined date only.
 */
export async function listAccountMembers(
  db: Db,
  accountId: string,
  canSeeEmails: boolean,
): Promise<AccountMember[]> {
  const rows = await db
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
    .orderBy(asc(profiles.createdAt));

  return rows.flatMap((row) => {
    if (!isAccountRole(row.accountRole)) return [];
    return [
      {
        id: row.profileId,
        user_id: row.userId,
        full_name: row.fullName ?? "",
        email: canSeeEmails ? row.email : null,
        avatar_url: row.avatarUrl ?? null,
        role: row.accountRole,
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
