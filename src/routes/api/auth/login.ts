import { eq } from "drizzle-orm";
import { createFileRoute } from "@tanstack/react-router";
import { getDb } from "@/db";
import { accounts, profiles, users } from "@/db/schema";
import { toErrorResponse } from "@/lib/auth/account";
import { verifyPassword } from "@/lib/auth/password";
import { isAccountRole } from "@/lib/auth/roles";
import { createSession } from "@/lib/auth/session";
import { DEFAULT_CURRENCY } from "@/lib/currency";
import {
  checkRateLimit,
  getClientIp,
  rateLimitResponse,
} from "@/lib/rate-limit";
import { getRequestScope } from "@/lib/runtime-context";

const LOGIN_RATE_LIMIT = { limit: 20, windowMs: 60_000 } as const;

export const Route = createFileRoute("/api/auth/login")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        try {
          const ip = getClientIp(request);
          const limit = checkRateLimit(`auth:login:${ip}`, LOGIN_RATE_LIMIT);
          if (!limit.success) return rateLimitResponse(limit);

          const body = (await request.json().catch(() => null)) as {
            email?: unknown;
            password?: unknown;
          } | null;

          const email =
            typeof body?.email === "string"
              ? body.email.trim().toLowerCase()
              : "";
          const password =
            typeof body?.password === "string" ? body.password : "";

          if (!email || !password) {
            return Response.json(
              { error: "Email and password are required" },
              { status: 400 },
            );
          }

          const db = getDb();
          const [row] = await db
            .select({
              userId: users.id,
              userEmail: users.email,
              passwordHash: users.passwordHash,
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
            .leftJoin(profiles, eq(profiles.userId, users.id))
            .leftJoin(accounts, eq(accounts.id, profiles.accountId))
            .where(eq(users.email, email))
            .limit(1);

          if (!row) {
            return Response.json(
              { error: "Invalid email or password" },
              { status: 401 },
            );
          }

          const valid = await verifyPassword(password, row.passwordHash);
          if (!valid) {
            return Response.json(
              { error: "Invalid email or password" },
              { status: 401 },
            );
          }

          if (
            !row.profileId ||
            !row.accountId ||
            !row.accountName ||
            !isAccountRole(row.accountRole)
          ) {
            return Response.json(
              { error: "Profile is not linked to an account" },
              { status: 403 },
            );
          }

          const { cookies } = await createSession(db, row.userId, request);

          const headers = new Headers();
          if (!getRequestScope()) {
            for (const cookie of cookies) {
              headers.append("Set-Cookie", cookie);
            }
          }

          return Response.json(
            {
              user: {
                id: row.userId,
                email: row.userEmail,
                email_verified_at: row.emailVerifiedAt?.toISOString() ?? null,
                must_change_password: row.mustChangePassword,
                created_at: row.userCreatedAt?.toISOString() ?? null,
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
              account: {
                id: row.accountId,
                name: row.accountName,
                default_currency: row.defaultCurrency ?? DEFAULT_CURRENCY,
                reply_target_minutes: row.replyTargetMinutes ?? 5,
              },
            },
            { headers },
          );
        } catch (err) {
          return toErrorResponse(err);
        }
      },
    },
  },
});
