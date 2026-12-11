import { and, eq, isNull } from "drizzle-orm";
import { createFileRoute } from "@tanstack/react-router";
import { apiKeys } from "@/db/schema";
import { isUuid } from "@/lib/api/v1/pagination";
import { requireRole, toErrorResponse } from "@/lib/auth/account";
import { getT } from "@/lib/i18n/translate";
import {
  checkRateLimit,
  rateLimitResponse,
  RATE_LIMITS,
} from "@/lib/rate-limit";

const t = getT("Api");

export const Route = createFileRoute("/api/account/api-keys/$id")({
  server: {
    handlers: {
      DELETE: async ({ request, params }) => {
        try {
          const ctx = await requireRole(request, "admin");

          const limit = checkRateLimit(
            `admin:apiKeyRevoke:${ctx.userId}`,
            RATE_LIMITS.adminAction,
          );
          if (!limit.success) return rateLimitResponse(limit);

          if (!isUuid(params.id)) {
            return Response.json(
              { error: t("account.apiKeys.notFoundOrRevoked") },
              { status: 404 },
            );
          }

          const updated = await ctx.db
            .update(apiKeys)
            .set({ revokedAt: new Date() })
            .where(
              and(
                eq(apiKeys.id, params.id),
                eq(apiKeys.accountId, ctx.accountId),
                isNull(apiKeys.revokedAt),
              ),
            )
            .returning({ id: apiKeys.id });

          if (updated.length === 0) {
            return Response.json(
              { error: t("account.apiKeys.notFoundOrRevoked") },
              { status: 404 },
            );
          }

          return Response.json({ success: true });
        } catch (err) {
          return toErrorResponse(err);
        }
      },
    },
  },
});
