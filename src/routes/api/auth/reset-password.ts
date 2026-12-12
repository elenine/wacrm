import { createHash } from "node:crypto";
import { and, eq, gt, isNull, sql } from "drizzle-orm";
import { createFileRoute } from "@tanstack/react-router";
import { getDb } from "@/db";
import { passwordResetTokens, sessions, users } from "@/db/schema";
import { DbServiceError } from "@/db/services/errors";
import { toErrorResponse } from "@/lib/auth/account";
import { hashPassword } from "@/lib/auth/password";
import { createSession } from "@/lib/auth/session";
import {
  checkRateLimit,
  getClientIp,
  rateLimitResponse,
} from "@/lib/rate-limit";
import { getRequestScope } from "@/lib/runtime-context";

const RESET_PASSWORD_RATE_LIMIT = { limit: 10, windowMs: 60_000 } as const;
const MIN_PASSWORD_LENGTH = 6;

export const Route = createFileRoute("/api/auth/reset-password")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        try {
          const ip = getClientIp(request);
          const limit = checkRateLimit(
            `auth:resetPassword:${ip}`,
            RESET_PASSWORD_RATE_LIMIT,
          );
          if (!limit.success) return rateLimitResponse(limit);

          const body = (await request.json().catch(() => null)) as {
            token?: unknown;
            newPassword?: unknown;
          } | null;

          const token =
            typeof body?.token === "string" ? body.token.trim() : "";
          const newPassword =
            typeof body?.newPassword === "string" ? body.newPassword : "";

          if (!token) {
            return Response.json(
              { error: "Reset token is required" },
              { status: 400 },
            );
          }
          if (newPassword.length < MIN_PASSWORD_LENGTH) {
            return Response.json(
              {
                error: `New password must be at least ${MIN_PASSWORD_LENGTH} characters`,
              },
              { status: 400 },
            );
          }

          const tokenHash = createHash("sha256").update(token).digest("hex");
          const passwordHash = await hashPassword(newPassword);
          const db = getDb();

          const userId = await db.transaction(async (tx) => {
            const [resetRow] = await tx
              .select({
                id: passwordResetTokens.id,
                userId: passwordResetTokens.userId,
              })
              .from(passwordResetTokens)
              .where(
                and(
                  eq(passwordResetTokens.tokenHash, tokenHash),
                  isNull(passwordResetTokens.usedAt),
                  gt(passwordResetTokens.expiresAt, sql`NOW()`),
                ),
              )
              .for("update");

            if (!resetRow) {
              throw new DbServiceError(
                400,
                "invalid_token",
                "Reset link is invalid or has expired",
              );
            }

            await tx
              .update(users)
              .set({ passwordHash, mustChangePassword: false })
              .where(eq(users.id, resetRow.userId));

            await tx
              .update(passwordResetTokens)
              .set({ usedAt: sql`NOW()` })
              .where(eq(passwordResetTokens.id, resetRow.id));

            await tx
              .update(sessions)
              .set({ revokedAt: sql`NOW()` })
              .where(
                and(
                  eq(sessions.userId, resetRow.userId),
                  isNull(sessions.revokedAt),
                ),
              );

            return resetRow.userId;
          });

          const { cookies } = await createSession(db, userId, request);
          const headers = new Headers();
          if (!getRequestScope()) {
            for (const cookie of cookies) {
              headers.append("Set-Cookie", cookie);
            }
          }

          return Response.json({ success: true }, { headers });
        } catch (err) {
          return toErrorResponse(err);
        }
      },
    },
  },
});
