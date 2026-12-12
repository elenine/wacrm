import { and, eq, inArray, isNull, or, sql } from "drizzle-orm";
import { createFileRoute } from "@tanstack/react-router";
import { conversations, messages } from "@/db/schema";
import { getCurrentAccount, toErrorResponse } from "@/lib/auth/account";
import {
  loadNumberAccess,
  readRequestedScope,
  resolveScope,
} from "@/lib/auth/number-access";
import { listNumberSummaries } from "@/lib/numbers/summary";

const DAYS = 7;

// Per-number breakdown for the dashboard: open / unread / unassigned,
// average first reply and share answered within the number's reply target.
export const Route = createFileRoute("/api/dashboard/numbers")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        try {
          const ctx = await getCurrentAccount(request);
          const access = await loadNumberAccess(ctx);
          const scope = resolveScope(access, readRequestedScope(request));
          const summaries = (await listNumberSummaries(ctx, { withUnread: true })).filter(
            (n) => scope.ids.includes(n.id),
          );
          if (summaries.length === 0) return Response.json({ numbers: [] });

          const ids = summaries.map((n) => n.id);
          const defaultId = access.defaultConfigId;
          const includeNull = defaultId !== null && ids.includes(defaultId);
          const numberMatch = includeNull
            ? or(
                inArray(conversations.whatsappConfigId, ids),
                isNull(conversations.whatsappConfigId),
              )
            : inArray(conversations.whatsappConfigId, ids);

          // open + unassigned per number
          const counts = await ctx.db
            .select({
              id: conversations.whatsappConfigId,
              open: sql<number>`count(*) FILTER (WHERE ${conversations.status} <> 'closed')::int`,
              unassigned: sql<number>`count(*) FILTER (WHERE ${conversations.status} = 'open' AND ${conversations.assignedAgentId} IS NULL)::int`,
            })
            .from(conversations)
            .where(and(eq(conversations.accountId, ctx.accountId), numberMatch))
            .groupBy(conversations.whatsappConfigId);
          const byId = new Map<string, { open: number; unassigned: number }>();
          for (const c of counts) {
            const key = c.id ?? defaultId;
            if (!key) continue;
            const cur = byId.get(key) ?? { open: 0, unassigned: 0 };
            cur.open += c.open;
            cur.unassigned += c.unassigned;
            byId.set(key, cur);
          }

          // First human reply latency per customer turn over the last week,
          // grouped by number, plus how many met the number's reply target.
          const acct = ctx.account.reply_target_minutes;
          const reply = await ctx.db.execute<{
            cfg: string | null;
            avg_minutes: number | null;
            total: number;
            within: number;
          }>(sql`
            WITH msgs AS (
              SELECT m.id, m.conversation_id, m.sender_type, m.created_at,
                     COALESCE(c.whatsapp_config_id, ${defaultId}::uuid) AS cfg,
                     lag(m.sender_type) OVER (
                       PARTITION BY m.conversation_id ORDER BY m.created_at, m.id
                     ) AS prev_type
              FROM ${messages} m
              JOIN ${conversations} c ON c.id = m.conversation_id
              WHERE c.account_id = ${ctx.accountId}::uuid
                AND m.created_at >= now() - make_interval(days => ${DAYS})
            ),
            asks AS (
              SELECT * FROM msgs
              WHERE sender_type = 'customer' AND prev_type IS DISTINCT FROM 'customer'
            ),
            timed AS (
              SELECT a.cfg,
                     extract(epoch FROM (
                       SELECT min(m2.created_at) FROM ${messages} m2
                       WHERE m2.conversation_id = a.conversation_id
                         AND m2.sender_type = 'agent'
                         AND m2.status <> 'failed'
                         AND m2.created_at > a.created_at
                     ) - a.created_at) / 60.0 AS minutes
              FROM asks a
            )
            SELECT t.cfg,
                   avg(t.minutes)::float AS avg_minutes,
                   count(*)::int AS total,
                   count(*) FILTER (
                     WHERE t.minutes <= COALESCE(s.reply_target_minutes, ${acct}::int)
                   )::int AS within
            FROM timed t
            LEFT JOIN whatsapp_number_settings s ON s.whatsapp_config_id = t.cfg
            WHERE t.minutes IS NOT NULL
            GROUP BY t.cfg
          `);
          const replyById = new Map<
            string,
            { avg: number | null; total: number; within: number }
          >();
          for (const row of reply.rows) {
            if (!row.cfg) continue;
            replyById.set(row.cfg, {
              avg: row.avg_minutes,
              total: row.total,
              within: row.within,
            });
          }

          const numbers = summaries.map((n) => {
            const c = byId.get(n.id) ?? { open: 0, unassigned: 0 };
            const r = replyById.get(n.id);
            return {
              id: n.id,
              label: n.label,
              display_phone_number: n.display_phone_number,
              color: n.color,
              open: c.open,
              unread: n.unread_count ?? 0,
              unassigned: c.unassigned,
              avg_first_reply_minutes:
                r?.avg != null ? Math.round(r.avg * 10) / 10 : null,
              sla_met_pct:
                r && r.total > 0 ? Math.round((r.within / r.total) * 100) : null,
              target_minutes: n.reply_target_minutes ?? acct,
              open_now: n.open_now,
            };
          });
          return Response.json({ numbers });
        } catch (err) {
          return toErrorResponse(err);
        }
      },
    },
  },
});
