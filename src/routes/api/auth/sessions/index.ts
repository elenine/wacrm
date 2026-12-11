import { and, desc, eq, gt, isNull } from "drizzle-orm";
import { createFileRoute } from "@tanstack/react-router";
import { sessions } from "@/db/schema";
import { getCurrentAccount, toErrorResponse } from "@/lib/auth/account";

export const Route = createFileRoute("/api/auth/sessions/")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        try {
          const ctx = await getCurrentAccount(request);
          const now = new Date();
          const rows = await ctx.db
            .select({
              id: sessions.id,
              userAgent: sessions.userAgent,
              ipAddress: sessions.ipAddress,
              createdAt: sessions.createdAt,
              lastSeenAt: sessions.lastSeenAt,
              expiresAt: sessions.expiresAt,
            })
            .from(sessions)
            .where(
              and(
                eq(sessions.userId, ctx.userId),
                isNull(sessions.revokedAt),
                gt(sessions.expiresAt, now),
              ),
            )
            .orderBy(desc(sessions.createdAt));

          return Response.json({
            sessions: rows.map((row) => ({
              id: row.id,
              user_agent: row.userAgent,
              ip_address: row.ipAddress,
              created_at: row.createdAt.toISOString(),
              last_seen_at: row.lastSeenAt.toISOString(),
              expires_at: row.expiresAt.toISOString(),
              is_current: row.id === ctx.sessionId,
            })),
          });
        } catch (err) {
          return toErrorResponse(err);
        }
      },
    },
  },
});
