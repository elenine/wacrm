import { createHash, randomBytes } from "node:crypto";
import { eq } from "drizzle-orm";
import { createFileRoute } from "@tanstack/react-router";
import { getDb } from "@/db";
import { passwordResetTokens, users } from "@/db/schema";
import { toErrorResponse } from "@/lib/auth/account";
import { getEnvValue, getPublicSiteUrl } from "@/lib/env";
import {
  checkRateLimit,
  getClientIp,
  rateLimitResponse,
} from "@/lib/rate-limit";

const FORGOT_PASSWORD_RATE_LIMIT = { limit: 10, windowMs: 60_000 } as const;
const RESET_TTL_MS = 60 * 60 * 1000; // 1 hour
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export const Route = createFileRoute("/api/auth/forgot-password")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        try {
          const ip = getClientIp(request);
          const limit = checkRateLimit(
            `auth:forgotPassword:${ip}`,
            FORGOT_PASSWORD_RATE_LIMIT,
          );
          if (!limit.success) return rateLimitResponse(limit);

          const body = (await request.json().catch(() => null)) as {
            email?: unknown;
          } | null;

          const email =
            typeof body?.email === "string"
              ? body.email.trim().toLowerCase()
              : "";

          if (!EMAIL_RE.test(email)) {
            return Response.json(
              { error: "A valid email address is required" },
              { status: 400 },
            );
          }

          const db = getDb();
          const [user] = await db
            .select({ id: users.id, email: users.email })
            .from(users)
            .where(eq(users.email, email))
            .limit(1);

          let token: string | null = null;
          if (user) {
            token = randomBytes(32).toString("base64url");
            const tokenHash = createHash("sha256").update(token).digest("hex");
            await db.insert(passwordResetTokens).values({
              userId: user.id,
              tokenHash,
              expiresAt: new Date(Date.now() + RESET_TTL_MS),
            });
          }

          const resendApiKey = getEnvValue("RESEND_API_KEY");
          if (!resendApiKey) {
            return Response.json({
              ok: true,
              emailConfigured: false,
              message:
                "Email delivery is not configured on this server. Ask an administrator to run: pnpm register-user --reset-password --email <email>",
            });
          }

          if (user && token) {
            const resetUrl = `${getPublicSiteUrl()}/reset-password?token=${encodeURIComponent(token)}`;
            const from =
              getEnvValue("EMAIL_FROM") ?? "wacrm <noreply@wacrm.tech>";

            const resendRes = await fetch("https://api.resend.com/emails", {
              method: "POST",
              headers: {
                Authorization: `Bearer ${resendApiKey}`,
                "Content-Type": "application/json",
              },
              body: JSON.stringify({
                from,
                to: [user.email],
                subject: "Reset your wacrm password",
                html: `<p>Click the link below to reset your password. This link expires in 1 hour.</p><p><a href="${resetUrl}">${resetUrl}</a></p>`,
                text: `Reset your password (expires in 1 hour): ${resetUrl}`,
              }),
            });

            if (!resendRes.ok) {
              const detail = await resendRes.text().catch(() => "");
              console.error(
                "[POST /api/auth/forgot-password] Resend error:",
                resendRes.status,
                detail,
              );
              return Response.json(
                { error: "Failed to send password reset email" },
                { status: 502 },
              );
            }
          }

          return Response.json({ ok: true, emailConfigured: true });
        } catch (err) {
          return toErrorResponse(err);
        }
      },
    },
  },
});
