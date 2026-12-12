import { sql } from "drizzle-orm";
import { createFileRoute } from "@tanstack/react-router";
import { getCurrentAccount, toErrorResponse } from "@/lib/auth/account";
import {
  loadNumberAccess,
  readRequestedScope,
  resolveScope,
} from "@/lib/auth/number-access";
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

          // Whole workspace for admins on "all"; otherwise the scoped variant
          // limited to the numbers the caller may see / selected.
          const access = await loadNumberAccess(ctx);
          const scope = resolveScope(access, readRequestedScope(request));
          const result =
            access.isAdmin && scope.all
              ? await ctx.db.execute<{ overview: unknown }>(
                  sql`SELECT dashboard_overview(${ctx.accountId}::uuid, ${days}::int, ${tz}::text) AS overview`,
                )
              : await ctx.db.execute<{ overview: unknown }>(
                  sql`SELECT dashboard_overview_scoped(${ctx.accountId}::uuid, ${days}::int, ${tz}::text, ${
                    scope.ids.length
                      ? sql`ARRAY[${sql.join(
                          scope.ids.map((id) => sql`${id}::uuid`),
                          sql`, `,
                        )}]::uuid[]`
                      : sql`ARRAY[]::uuid[]`
                  }) AS overview`,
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
