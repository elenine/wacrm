import { eq } from "drizzle-orm";
import { getDb, type Db } from "@/db";
import { accounts, profiles, users } from "@/db/schema";
import { DEFAULT_CURRENCY } from "@/lib/currency";
import { getT } from "@/lib/i18n/translate";
import { resolveSession } from "./session";
import { hasMinRole, isAccountRole, type AccountRole } from "./roles";

const t = getT("LibErrors.auth");

export class UnauthorizedError extends Error {
  readonly status = 401 as const;
  constructor(message = t("unauthorized")) {
    super(message);
    this.name = "UnauthorizedError";
  }
}

export class ForbiddenError extends Error {
  readonly status = 403 as const;
  constructor(message = t("forbidden")) {
    super(message);
    this.name = "ForbiddenError";
  }
}

export function toErrorResponse(err: unknown): Response {
  if (err instanceof UnauthorizedError || err instanceof ForbiddenError) {
    return Response.json({ error: err.message }, { status: err.status });
  }
  if (
    err &&
    typeof err === "object" &&
    "status" in err &&
    typeof (err as { status: unknown }).status === "number" &&
    "message" in err &&
    typeof (err as { message: unknown }).message === "string"
  ) {
    const status = (err as { status: number }).status;
    if (status >= 400 && status < 500) {
      return Response.json(
        { error: (err as { message: string }).message },
        { status },
      );
    }
  }
  console.error("[toErrorResponse] uncategorized error:", err);
  return Response.json({ error: t("internal") }, { status: 500 });
}

export interface AccountContext {
  db: Db;
  userId: string;
  sessionId: string;
  accountId: string;
  role: AccountRole;
  account: {
    id: string;
    name: string;
    default_currency: string;
    reply_target_minutes: number;
  };
  profile: {
    id: string;
    user_id: string;
    full_name: string;
    email: string;
    avatar_url: string | null;
    role: string | null;
    beta_features: string[];
    account_id: string;
    account_role: AccountRole;
  };
  user: {
    id: string;
    email: string;
    email_verified_at: string | null;
    must_change_password: boolean;
    created_at: string | null;
  };
}

/**
 * Resolve the caller's session, user, profile, and account in a single query.
 * Throws `UnauthorizedError` (401) if no valid session cookie is present, or
 * `ForbiddenError` (403) if the profile/account link is missing or invalid.
 */
export async function getCurrentAccount(
  request: Request,
): Promise<AccountContext> {
  const db = getDb();
  const session = await resolveSession(request, db);
  if (!session) {
    throw new UnauthorizedError();
  }

  const [row] = await db
    .select({
      userId: users.id,
      userEmail: users.email,
      emailVerifiedAt: users.emailVerifiedAt,
      mustChangePassword: users.mustChangePassword,
      userCreatedAt: users.createdAt,
      profileId: profiles.id,
      fullName: profiles.fullName,
      profileEmail: profiles.email,
      avatarUrl: profiles.avatarUrl,
      legacyRole: profiles.role,
      betaFeatures: profiles.betaFeatures,
      accountId: profiles.accountId,
      accountRole: profiles.accountRole,
      accountName: accounts.name,
      defaultCurrency: accounts.defaultCurrency,
      replyTargetMinutes: accounts.replyTargetMinutes,
    })
    .from(users)
    .innerJoin(profiles, eq(profiles.userId, users.id))
    .innerJoin(accounts, eq(accounts.id, profiles.accountId))
    .where(eq(users.id, session.userId))
    .limit(1);

  if (!row) {
    throw new ForbiddenError(t("notLinked"));
  }
  if (!isAccountRole(row.accountRole)) {
    throw new ForbiddenError(`Unknown account role: ${row.accountRole}`);
  }

  return {
    db,
    userId: row.userId,
    sessionId: session.sessionId,
    accountId: row.accountId,
    role: row.accountRole,
    account: {
      id: row.accountId,
      name: row.accountName,
      default_currency: row.defaultCurrency ?? DEFAULT_CURRENCY,
      reply_target_minutes: row.replyTargetMinutes ?? 5,
    },
    profile: {
      id: row.profileId,
      user_id: row.userId,
      full_name: row.fullName,
      email: row.profileEmail,
      avatar_url: row.avatarUrl,
      role: row.legacyRole,
      beta_features: row.betaFeatures ?? [],
      account_id: row.accountId,
      account_role: row.accountRole,
    },
    user: {
      id: row.userId,
      email: row.userEmail,
      email_verified_at: row.emailVerifiedAt?.toISOString() ?? null,
      must_change_password: row.mustChangePassword,
      created_at: row.userCreatedAt?.toISOString() ?? null,
    },
  };
}

export async function requireRole(
  request: Request,
  min: AccountRole,
): Promise<AccountContext> {
  const ctx = await getCurrentAccount(request);
  if (!hasMinRole(ctx.role, min)) {
    throw new ForbiddenError(
      t("requiresRole", { min: t(`roleNames.${min}`) }),
    );
  }
  return ctx;
}
