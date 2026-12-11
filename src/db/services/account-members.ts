import { and, asc, eq, inArray, sql } from "drizzle-orm";
import type { Db } from "@/db";
import { accounts, conversations, profiles } from "@/db/schema";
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
