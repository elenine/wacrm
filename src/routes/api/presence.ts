import { eq } from "drizzle-orm";
import { createFileRoute } from "@tanstack/react-router";
import { memberPresence } from "@/db/schema";
import { touchPresence } from "@/db/services/presence";
import { getCurrentAccount, toErrorResponse } from "@/lib/auth/account";

export const Route = createFileRoute("/api/presence")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        try {
          const ctx = await getCurrentAccount(request);
          const rows = await ctx.db
            .select()
            .from(memberPresence)
            .where(eq(memberPresence.accountId, ctx.accountId));

          return Response.json({
            rows: rows.map((r) => ({
              user_id: r.userId,
              account_id: r.accountId,
              status: r.status as "online" | "away",
              last_seen_at: r.lastSeenAt.toISOString(),
            })),
          });
        } catch (err) {
          return toErrorResponse(err);
        }
      },
      POST: async ({ request }) => {
        try {
          const ctx = await getCurrentAccount(request);
          const body = (await request.json().catch(() => null)) as {
            status?: unknown;
          } | null;

          const status = body?.status;
          if (status !== "online" && status !== "away") {
            return Response.json(
              { error: "'status' must be 'online' or 'away'" },
              { status: 400 },
            );
          }

          const row = await touchPresence(ctx.db, {
            userId: ctx.userId,
            accountId: ctx.accountId,
            status,
          });

          return Response.json({ row });
        } catch (err) {
          return toErrorResponse(err);
        }
      },
    },
  },
});
