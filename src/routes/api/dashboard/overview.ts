import { sql } from "drizzle-orm";
import { createFileRoute } from "@tanstack/react-router";
import { getCurrentAccount, toErrorResponse } from "@/lib/auth/account";
import { parseOverviewRange } from "@/lib/dashboard/overview";

export const Route = createFileRoute("/api/dashboard/overview")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        try {
          const ctx = await getCurrentAccount(request);
          const url = new URL(request.url);
          const days = parseOverviewRange(url.searchParams.get("days"));
          const rawTz = url.searchParams.get("tz")?.trim();
          const tz = rawTz && rawTz.length <= 64 ? rawTz : "UTC";

          const result = await ctx.db.execute<{ overview: unknown }>(
            sql`SELECT dashboard_overview(${ctx.accountId}::uuid, ${days}::int, ${tz}::text) AS overview`,
          );

          const rawOverview = result.rows[0]?.overview;
          const overview =
            typeof rawOverview === "string"
              ? JSON.parse(rawOverview)
              : rawOverview;

          if (!overview) {
            return Response.json(
              { error: "Failed to load dashboard overview" },
              { status: 500 },
            );
          }

          return Response.json(overview);
        } catch (err) {
          return toErrorResponse(err);
        }
      },
    },
  },
});
