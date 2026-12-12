import { eq } from "drizzle-orm";
import { createFileRoute } from "@tanstack/react-router";
import { users } from "@/db/schema";
import { getCurrentAccount, toErrorResponse } from "@/lib/auth/account";
import { hashPassword, verifyPassword } from "@/lib/auth/password";
import { revokeAllUserSessions } from "@/lib/auth/session";

const MIN_PASSWORD_LENGTH = 6;

export const Route = createFileRoute("/api/auth/password")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        try {
          const ctx = await getCurrentAccount(request);

          const body = (await request.json().catch(() => null)) as {
            currentPassword?: unknown;
            newPassword?: unknown;
          } | null;

          const currentPassword =
            typeof body?.currentPassword === "string" ? body.currentPassword : "";
          const newPassword =
            typeof body?.newPassword === "string" ? body.newPassword : "";

          if (!currentPassword || !newPassword) {
            return Response.json(
              { error: "Current password and new password are required" },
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

          const [user] = await ctx.db
            .select({ passwordHash: users.passwordHash })
            .from(users)
            .where(eq(users.id, ctx.userId))
            .limit(1);

          if (!user || !(await verifyPassword(currentPassword, user.passwordHash))) {
            return Response.json(
              { error: "Current password is incorrect" },
              { status: 400 },
            );
          }

          const newHash = await hashPassword(newPassword);
          await ctx.db
            .update(users)
            .set({ passwordHash: newHash, mustChangePassword: false })
            .where(eq(users.id, ctx.userId));

          await revokeAllUserSessions(ctx.db, ctx.userId, ctx.sessionId);

          return Response.json({ success: true });
        } catch (err) {
          return toErrorResponse(err);
        }
      },
    },
  },
});
