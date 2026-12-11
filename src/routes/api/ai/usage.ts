import { and, desc, eq, gte } from "drizzle-orm";
import { createFileRoute } from "@tanstack/react-router";
import { aiUsageLog } from "@/db/schema";
import { requireRole, toErrorResponse } from "@/lib/auth/account";
import {
  resolveTimeZone,
  zonedDayKey,
  zonedDayStart,
  zonedLastNDayKeys,
} from "@/lib/ai/usage-days";
import { getT } from "@/lib/i18n/translate";

const t = getT("Api");

const MAX_ROWS = 10_000;
const DEFAULT_WINDOW_DAYS = 30;

export const Route = createFileRoute("/api/ai/usage")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        try {
          const { db, accountId } = await requireRole(request, "admin");

          const url = new URL(request.url);
          const rawDays = Number(url.searchParams.get("days"));
          const days =
            Number.isFinite(rawDays) && rawDays >= 1
              ? Math.min(90, Math.floor(rawDays))
              : DEFAULT_WINDOW_DAYS;

          const timeZone = resolveTimeZone(url.searchParams.get("tz"));
          const dayKeys = zonedLastNDayKeys(days, timeZone);
          const since = zonedDayStart(dayKeys[0], timeZone);

          let all;
          try {
            all = await db
              .select({
                createdAt: aiUsageLog.createdAt,
                mode: aiUsageLog.mode,
                provider: aiUsageLog.provider,
                model: aiUsageLog.model,
                promptTokens: aiUsageLog.promptTokens,
                completionTokens: aiUsageLog.completionTokens,
                totalTokens: aiUsageLog.totalTokens,
              })
              .from(aiUsageLog)
              .where(
                and(
                  eq(aiUsageLog.accountId, accountId),
                  gte(aiUsageLog.createdAt, since),
                ),
              )
              .orderBy(desc(aiUsageLog.createdAt), desc(aiUsageLog.id))
              .limit(MAX_ROWS + 1);
          } catch (error) {
            console.error("[ai/usage GET] fetch error:", error);
            return Response.json(
              { error: t("ai.loadUsageFailed") },
              { status: 500 },
            );
          }

          const truncated = all.length > MAX_ROWS;
          const rows = truncated ? all.slice(0, MAX_ROWS) : all;

          let promptTokens = 0;
          let completionTokens = 0;
          let totalTokens = 0;

          const byMode = {
            auto_reply: { calls: 0, tokens: 0 },
            draft: { calls: 0, tokens: 0 },
          };
          const modelMap = new Map<
            string,
            { model: string; provider: string; calls: number; tokens: number }
          >();

          const daily = new Map<
            string,
            { date: string; tokens: number; calls: number }
          >();
          for (const key of dayKeys) {
            daily.set(key, { date: key, tokens: 0, calls: 0 });
          }

          for (const r of rows) {
            promptTokens += r.promptTokens;
            completionTokens += r.completionTokens;
            totalTokens += r.totalTokens;

            const modeKey = r.mode as "auto_reply" | "draft";
            if (byMode[modeKey]) {
              byMode[modeKey].calls += 1;
              byMode[modeKey].tokens += r.totalTokens;
            }

            const mk = `${r.provider}:${r.model}`;
            const m =
              modelMap.get(mk) ?? {
                model: r.model,
                provider: r.provider,
                calls: 0,
                tokens: 0,
              };
            m.calls += 1;
            m.tokens += r.totalTokens;
            modelMap.set(mk, m);

            const bucket = daily.get(
              zonedDayKey(r.createdAt.toISOString(), timeZone),
            );
            if (bucket) {
              bucket.tokens += r.totalTokens;
              bucket.calls += 1;
            }
          }

          const byModel = [...modelMap.values()].sort(
            (a, b) => b.tokens - a.tokens,
          );

          return Response.json({
            window_days: days,
            time_zone: timeZone,
            truncated,
            totals: {
              calls: rows.length,
              prompt_tokens: promptTokens,
              completion_tokens: completionTokens,
              total_tokens: totalTokens,
            },
            by_mode: byMode,
            by_model: byModel,
            daily: [...daily.values()],
          });
        } catch (err) {
          return toErrorResponse(err);
        }
      },
    },
  },
});
