import { and, eq } from "drizzle-orm";
import { createFileRoute } from "@tanstack/react-router";
import { accountInvitations } from "@/db/schema";
import { isUuid } from "@/lib/api/v1/pagination";
import { requireRole, toErrorResponse } from "@/lib/auth/account";
import { getT } from "@/lib/i18n/translate";
import {
  checkRateLimit,
  rateLimitResponse,
  RATE_LIMITS,
} from "@/lib/rate-limit";

const t = getT("Api");

export const Route = createFileRoute("/api/account/invitations/$id")({
  server: {
    handlers: {
      DELETE: async ({ request, params }) => {
        try {
          const ctx = await requireRole(request, "admin");

          const limit = checkRateLimit(
            `admin:inviteRevoke:${ctx.userId}`,
            RATE_LIMITS.adminAction,
          );
          if (!limit.success) return rateLimitResponse(limit);

          if (!isUuid(params.id)) {
            return Response.json(
              { error: t("account.invitations.notFound") },
              { status: 404 },
            );
          }

          const deleted = await ctx.db
            .delete(accountInvitations)
            .where(
              and(
                eq(accountInvitations.id, params.id),
                eq(accountInvitations.accountId, ctx.accountId),
              ),
            )
            .returning({ id: accountInvitations.id });

          if (deleted.length === 0) {
            return Response.json(
              { error: t("account.invitations.notFound") },
              { status: 404 },
            );
          }

          return Response.json({ ok: true });
        } catch (err) {
          return toErrorResponse(err);
        }
      },
    },
  },
});
