import { and, eq, ne, sql } from "drizzle-orm";
import type { Db } from "@/db";
import { accountInvitations, accounts, profiles, users } from "@/db/schema";
import { hashPassword } from "@/lib/auth/password";
import { DbServiceError } from "./errors";
import { applyInvitationNumberAccess } from "./number-access";

export type PeekInvitationResult =
  | {
      ok: true;
      account_name: string;
      role: "admin" | "agent" | "viewer";
      expires_at: string;
    }
  | {
      ok: false;
      reason: "not_found" | "expired" | "used";
    };

export async function peekInvitation(
  db: Db,
  tokenHash: string,
): Promise<PeekInvitationResult> {
  const [inv] = await db
    .select({
      id: accountInvitations.id,
      accountId: accountInvitations.accountId,
      role: accountInvitations.role,
      expiresAt: accountInvitations.expiresAt,
      acceptedAt: accountInvitations.acceptedAt,
      accountName: accounts.name,
    })
    .from(accountInvitations)
    .innerJoin(accounts, eq(accounts.id, accountInvitations.accountId))
    .where(eq(accountInvitations.tokenHash, tokenHash))
    .limit(1);

  if (!inv) {
    return { ok: false, reason: "not_found" };
  }
  if (inv.acceptedAt) {
    return { ok: false, reason: "used" };
  }
  if (inv.expiresAt.getTime() <= Date.now()) {
    return { ok: false, reason: "expired" };
  }

  return {
    ok: true,
    account_name: inv.accountName,
    role: inv.role as "admin" | "agent" | "viewer",
    expires_at: inv.expiresAt.toISOString(),
  };
}

/**
 * Every account-scoped table containing domain data that would be orphaned
 * if the caller's solo personal account were deleted during invitation redeem.
 * Matches `redeem_invitation` (migration 047) plus `pending_message_statuses`.
 */
const ACCOUNT_DOMAIN_TABLES = [
  "contacts",
  "conversations",
  "broadcasts",
  "automations",
  "automation_logs",
  "automation_pending_executions",
  "flows",
  "flow_runs",
  "pipelines",
  "deals",
  "message_templates",
  "tags",
  "custom_fields",
  "contact_notes",
  "whatsapp_config",
  "api_keys",
  "webhook_endpoints",
  "quick_replies",
  "notifications",
  "ai_configs",
  "ai_knowledge_documents",
  "ai_knowledge_chunks",
  "ai_usage_log",
  "ai_number_agents",
  "whatsapp_number_settings",
  "pending_message_statuses",
] as const;

export async function redeemInvitation(
  db: Db,
  callerUserId: string,
  tokenHash: string,
): Promise<string> {
  return db.transaction(async (tx) => {
    const [inv] = await tx
      .select()
      .from(accountInvitations)
      .where(eq(accountInvitations.tokenHash, tokenHash))
      .for("update");

    if (!inv) {
      throw new DbServiceError(404, "not_found", "Invitation not found");
    }
    if (inv.acceptedAt) {
      throw new DbServiceError(
        409,
        "already_used",
        "Invitation has already been redeemed",
      );
    }
    if (inv.expiresAt.getTime() <= Date.now()) {
      throw new DbServiceError(410, "expired", "Invitation has expired");
    }

    const [callerAccount] = await tx
      .select({
        profileId: profiles.id,
        oldAccountId: profiles.accountId,
        oldAccountOwner: accounts.ownerUserId,
      })
      .from(profiles)
      .innerJoin(accounts, eq(accounts.id, profiles.accountId))
      .where(eq(profiles.userId, callerUserId))
      .for("update");

    if (!callerAccount) {
      throw new DbServiceError(403, "forbidden", "Caller has no profile");
    }
    if (callerAccount.oldAccountId === inv.accountId) {
      throw new DbServiceError(
        409,
        "conflict",
        "You are already a member of this account",
      );
    }
    if (callerAccount.oldAccountOwner !== callerUserId) {
      throw new DbServiceError(
        409,
        "conflict",
        "You are already in a shared account; sign up with a different email to join this one",
      );
    }

    const [otherMember] = await tx
      .select({ id: profiles.id })
      .from(profiles)
      .where(
        and(
          eq(profiles.accountId, callerAccount.oldAccountId),
          ne(profiles.userId, callerUserId),
        ),
      )
      .limit(1);

    if (otherMember) {
      throw new DbServiceError(
        409,
        "conflict",
        "Your account has other members; remove them or transfer ownership before joining another account",
      );
    }

    const unionChecks = sql.join(
      ACCOUNT_DOMAIN_TABLES.map(
        (tableName) =>
          sql`SELECT 1 FROM ${sql.raw(tableName)} WHERE account_id = ${callerAccount.oldAccountId}::uuid`,
      ),
      sql` UNION ALL `,
    );
    const hasDataResult = await tx.execute<{ has_data: boolean }>(
      sql`SELECT EXISTS (${unionChecks} LIMIT 1) AS has_data`,
    );
    if (hasDataResult.rows[0]?.has_data) {
      throw new DbServiceError(
        409,
        "conflict",
        "Your account already contains data; sign up with a different email to join this one",
      );
    }

    await tx
      .update(profiles)
      .set({
        accountId: inv.accountId,
        accountRole: inv.role,
      })
      .where(eq(profiles.userId, callerUserId));

    await applyInvitationNumberAccess(tx, inv.accountId, callerUserId, inv);

    await tx
      .update(accountInvitations)
      .set({
        acceptedAt: new Date(),
        acceptedByUserId: callerUserId,
      })
      .where(eq(accountInvitations.id, inv.id));

    await tx
      .delete(accounts)
      .where(eq(accounts.id, callerAccount.oldAccountId));

    return inv.accountId;
  });
}

/**
 * Allows a brand-new invited visitor to accept an invite directly on
 * `/join/$token` by creating their user + profile in the target account,
 * while keeping public `/signup` disabled.
 */
export async function acceptInvitationNewUser(
  db: Db,
  args: {
    tokenHash: string;
    email: string;
    fullName: string;
    password: string;
  },
): Promise<{ userId: string; accountId: string; role: string }> {
  const email = args.email.trim().toLowerCase();
  const fullName = args.fullName.trim();
  const passwordHash = await hashPassword(args.password);

  return db.transaction(async (tx) => {
    const [inv] = await tx
      .select()
      .from(accountInvitations)
      .where(eq(accountInvitations.tokenHash, args.tokenHash))
      .for("update");

    if (!inv) {
      throw new DbServiceError(404, "not_found", "Invitation not found");
    }
    if (inv.acceptedAt) {
      throw new DbServiceError(
        409,
        "already_used",
        "Invitation has already been redeemed",
      );
    }
    if (inv.expiresAt.getTime() <= Date.now()) {
      throw new DbServiceError(410, "expired", "Invitation has expired");
    }

    const [existingUser] = await tx
      .select({ id: users.id })
      .from(users)
      .where(eq(users.email, email))
      .limit(1);

    if (existingUser) {
      throw new DbServiceError(
        409,
        "email_exists",
        "An account with this email already exists. Please sign in to accept the invitation.",
      );
    }

    const [createdUser] = await tx
      .insert(users)
      .values({
        email,
        passwordHash,
        emailVerifiedAt: new Date(),
      })
      .returning({ id: users.id });

    await tx.insert(profiles).values({
      userId: createdUser.id,
      fullName,
      email,
      accountId: inv.accountId,
      accountRole: inv.role,
    });

    await applyInvitationNumberAccess(tx, inv.accountId, createdUser.id, inv);

    await tx
      .update(accountInvitations)
      .set({
        acceptedAt: new Date(),
        acceptedByUserId: createdUser.id,
      })
      .where(eq(accountInvitations.id, inv.id));

    return {
      userId: createdUser.id,
      accountId: inv.accountId,
      role: inv.role,
    };
  });
}
