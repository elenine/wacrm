import { and, asc, eq, inArray, sql } from "drizzle-orm";
import type { Db } from "@/db";
import {
  accounts,
  conversations,
  profiles,
  users,
  whatsappNumberMembers,
} from "@/db/schema";
import { hashPassword } from "@/lib/auth/password";
import {
  deriveMemberAccountRole,
  type MemberCreateInput,
  type NumberGrantInput,
} from "@/lib/account/member-create";
import { isUniqueViolation } from "@/lib/contacts/dedupe";
import { notifyAccessChanged } from "./number-access";
import type { AccountRole } from "@/lib/auth/roles";
import { publishRealtimeEvent } from "@/lib/realtime/publish";
import { DbServiceError } from "./errors";

export async function setMemberRole(
  db: Db,
  callerUserId: string,
  targetUserId: string,
  newRole: AccountRole,
): Promise<void> {
  if (callerUserId === targetUserId) {
    throw new DbServiceError(400, "invalid_input", "Cannot change your own role");
  }
  if (newRole === "owner") {
    throw new DbServiceError(
      400,
      "invalid_input",
      "Use transfer_account_ownership to promote to owner",
    );
  }

  await db.transaction(async (tx) => {
    // Lock caller + target profiles in deterministic user_id order (deadlock-free).
    const locked = await tx
      .select()
      .from(profiles)
      .where(inArray(profiles.userId, [callerUserId, targetUserId]))
      .orderBy(asc(profiles.userId))
      .for("update");

    const caller = locked.find((p) => p.userId === callerUserId);
    if (!caller) {
      throw new DbServiceError(403, "forbidden", "Caller has no account");
    }
    if (caller.accountRole !== "owner" && caller.accountRole !== "admin") {
      throw new DbServiceError(
        403,
        "forbidden",
        "This action requires the admin role or higher",
      );
    }

    const target = locked.find((p) => p.userId === targetUserId);
    if (!target) {
      throw new DbServiceError(404, "not_found", "Target user not found");
    }
    if (target.accountId !== caller.accountId) {
      throw new DbServiceError(
        403,
        "forbidden",
        "Target user is not a member of your account",
      );
    }
    if (target.accountRole === "owner") {
      throw new DbServiceError(
        400,
        "invalid_input",
        "Use transfer_account_ownership to demote an owner",
      );
    }

    await tx
      .update(profiles)
      .set({ accountRole: newRole })
      .where(eq(profiles.userId, targetUserId));
  });
}

export async function removeAccountMember(
  db: Db,
  callerUserId: string,
  targetUserId: string,
): Promise<{ newAccountId: string; oldAccountId: string }> {
  if (callerUserId === targetUserId) {
    throw new DbServiceError(
      400,
      "invalid_input",
      "Cannot remove yourself; transfer ownership or leave the account instead",
    );
  }

  const result = await db.transaction(async (tx) => {
    const locked = await tx
      .select()
      .from(profiles)
      .where(inArray(profiles.userId, [callerUserId, targetUserId]))
      .orderBy(asc(profiles.userId))
      .for("update");

    const caller = locked.find((p) => p.userId === callerUserId);
    if (!caller) {
      throw new DbServiceError(403, "forbidden", "Caller has no account");
    }
    if (caller.accountRole !== "owner" && caller.accountRole !== "admin") {
      throw new DbServiceError(
        403,
        "forbidden",
        "This action requires the admin role or higher",
      );
    }

    const target = locked.find((p) => p.userId === targetUserId);
    if (!target) {
      throw new DbServiceError(404, "not_found", "Target user not found");
    }
    if (target.accountId !== caller.accountId) {
      throw new DbServiceError(
        403,
        "forbidden",
        "Target user is not a member of your account",
      );
    }
    if (target.accountRole === "owner") {
      throw new DbServiceError(
        400,
        "invalid_input",
        "Cannot remove the account owner; transfer ownership first",
      );
    }

    const oldAccountId = target.accountId;
    const personalName =
      target.fullName?.trim() || target.email || "My account";

    const [newAccount] = await tx
      .insert(accounts)
      .values({
        name: personalName,
        ownerUserId: targetUserId,
      })
      .returning({ id: accounts.id });

    await tx
      .update(profiles)
      .set({
        accountId: newAccount.id,
        accountRole: "owner",
      })
      .where(eq(profiles.userId, targetUserId));

    // Per-number grants belong to the account the user just left.
    await tx
      .delete(whatsappNumberMembers)
      .where(
        and(
          eq(whatsappNumberMembers.accountId, oldAccountId),
          eq(whatsappNumberMembers.userId, targetUserId),
        ),
      );

    const unassigned = await tx
      .update(conversations)
      .set({ assignedAgentId: null, updatedAt: sql`NOW()` })
      .where(
        and(
          eq(conversations.accountId, oldAccountId),
          eq(conversations.assignedAgentId, targetUserId),
        ),
      )
      .returning();

    return {
      newAccountId: newAccount.id,
      oldAccountId,
      unassigned,
    };
  });

  for (const conv of result.unassigned) {
    publishRealtimeEvent(result.oldAccountId, {
      table: "conversations",
      eventType: "UPDATE",
      new: {
        id: conv.id,
        account_id: conv.accountId,
        assigned_agent_id: null,
        status: conv.status,
      },
      old: { id: conv.id },
    });
  }

  return {
    newAccountId: result.newAccountId,
    oldAccountId: result.oldAccountId,
  };
}

export async function transferAccountOwnership(
  db: Db,
  callerUserId: string,
  newOwnerUserId: string,
): Promise<void> {
  if (callerUserId === newOwnerUserId) {
    throw new DbServiceError(
      400,
      "invalid_input",
      "You are already the owner",
    );
  }

  await db.transaction(async (tx) => {
    const locked = await tx
      .select()
      .from(profiles)
      .where(inArray(profiles.userId, [callerUserId, newOwnerUserId]))
      .orderBy(asc(profiles.userId))
      .for("update");

    const caller = locked.find((p) => p.userId === callerUserId);
    if (!caller) {
      throw new DbServiceError(403, "forbidden", "Caller has no account");
    }
    if (caller.accountRole !== "owner") {
      throw new DbServiceError(
        403,
        "forbidden",
        "Only the account owner can transfer ownership",
      );
    }

    const target = locked.find((p) => p.userId === newOwnerUserId);
    if (!target) {
      throw new DbServiceError(404, "not_found", "Target user not found");
    }
    if (target.accountId !== caller.accountId) {
      throw new DbServiceError(
        403,
        "forbidden",
        "Target user is not a member of your account",
      );
    }

    await tx
      .update(profiles)
      .set({ accountRole: "admin" })
      .where(eq(profiles.userId, callerUserId));

    await tx
      .update(profiles)
      .set({ accountRole: "owner" })
      .where(eq(profiles.userId, newOwnerUserId));

    await tx
      .update(accounts)
      .set({ ownerUserId: newOwnerUserId })
      .where(eq(accounts.id, caller.accountId));
  });
}

/**
 * Admin-created user (no invite link): inserts the user, profile and the
 * per-number grants in one transaction. The password is hashed here and
 * never logged.
 */
export async function createAccountMember(
  db: Db,
  accountId: string,
  input: MemberCreateInput,
): Promise<{ userId: string; accountRole: "admin" | "agent" | "viewer" }> {
  const passwordHash = await hashPassword(input.password);
  const accountRole =
    input.workspaceRole === "admin"
      ? ("admin" as const)
      : deriveMemberAccountRole(input.grants);
  try {
    return await db.transaction(async (tx) => {
      const [existing] = await tx
        .select({ id: users.id })
        .from(users)
        .where(eq(users.email, input.email))
        .limit(1);
      if (existing) {
        throw new DbServiceError(
          409,
          "email_exists",
          "A user with this email already exists",
        );
      }
      const [created] = await tx
        .insert(users)
        .values({
          email: input.email,
          passwordHash,
          emailVerifiedAt: new Date(),
          mustChangePassword: input.requirePasswordChange,
        })
        .returning({ id: users.id });
      await tx.insert(profiles).values({
        userId: created.id,
        fullName: input.fullName,
        email: input.email,
        accountId,
        accountRole,
      });
      if (input.workspaceRole === "member" && input.grants.length > 0) {
        await tx.insert(whatsappNumberMembers).values(
          input.grants.map((g) => ({
            accountId,
            whatsappConfigId: g.whatsappConfigId,
            userId: created.id,
            role: g.role,
          })),
        );
      }
      return { userId: created.id, accountRole };
    });
  } catch (err) {
    if (isUniqueViolation(err)) {
      throw new DbServiceError(
        409,
        "email_exists",
        "A user with this email already exists",
      );
    }
    throw err;
  }
}

/**
 * Admin sets a member's workspace role + per-number access in one go.
 * Admin → clears grants. Member → replaces grants and derives the stored
 * account role from them. Owners and yourself can't be changed here.
 */
export async function setMemberAccess(
  db: Db,
  callerUserId: string,
  targetUserId: string,
  next: { workspaceRole: "admin" | "member"; grants: NumberGrantInput[] },
): Promise<void> {
  if (callerUserId === targetUserId) {
    throw new DbServiceError(400, "invalid_input", "Cannot change your own access");
  }
  const accountId = await db.transaction(async (tx) => {
    const locked = await tx
      .select()
      .from(profiles)
      .where(inArray(profiles.userId, [callerUserId, targetUserId]))
      .orderBy(asc(profiles.userId))
      .for("update");
    const caller = locked.find((p) => p.userId === callerUserId);
    if (!caller || (caller.accountRole !== "owner" && caller.accountRole !== "admin")) {
      throw new DbServiceError(403, "forbidden", "This action requires the admin role or higher");
    }
    const target = locked.find((p) => p.userId === targetUserId);
    if (!target) {
      throw new DbServiceError(404, "not_found", "Target user not found");
    }
    if (target.accountId !== caller.accountId) {
      throw new DbServiceError(403, "forbidden", "Target user is not a member of your account");
    }
    if (target.accountRole === "owner") {
      throw new DbServiceError(400, "invalid_input", "The owner always has access to every number");
    }

    await tx
      .delete(whatsappNumberMembers)
      .where(
        and(
          eq(whatsappNumberMembers.accountId, caller.accountId),
          eq(whatsappNumberMembers.userId, targetUserId),
        ),
      );
    if (next.workspaceRole === "admin") {
      await tx
        .update(profiles)
        .set({ accountRole: "admin" })
        .where(eq(profiles.userId, targetUserId));
    } else {
      if (next.grants.length > 0) {
        await tx.insert(whatsappNumberMembers).values(
          next.grants.map((g) => ({
            accountId: caller.accountId,
            whatsappConfigId: g.whatsappConfigId,
            userId: targetUserId,
            role: g.role,
          })),
        );
      }
      await tx
        .update(profiles)
        .set({ accountRole: deriveMemberAccountRole(next.grants) })
        .where(eq(profiles.userId, targetUserId));
    }
    return caller.accountId;
  });
  notifyAccessChanged(accountId, targetUserId);
}
