import { createFileRoute } from "@tanstack/react-router";
import { transferAccountOwnership } from "@/db/services/account-members";
import { isUuid } from "@/lib/api/v1/pagination";
import { requireRole, toErrorResponse } from "@/lib/auth/account";
import { getT } from "@/lib/i18n/translate";
import {
  checkRateLimit,
  rateLimitResponse,
  RATE_LIMITS,
} from "@/lib/rate-limit";

const t = getT("Api");

export const Route = createFileRoute("/api/account/transfer-ownership")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        try {
          const ctx = await requireRole(request, "owner");

          const limit = checkRateLimit(
            `admin:transferOwnership:${ctx.userId}`,
            RATE_LIMITS.adminAction,
          );
          if (!limit.success) return rateLimitResponse(limit);

          const body = (await request.json().catch(() => null)) as {
            newOwnerUserId?: unknown;
          } | null;
          const newOwnerUserId = body?.newOwnerUserId;

          if (typeof newOwnerUserId !== "string" || !isUuid(newOwnerUserId)) {
            return Response.json(
              { error: t("account.newOwnerInvalid") },
              { status: 400 },
            );
          }

          await transferAccountOwnership(ctx.db, ctx.userId, newOwnerUserId);

          return Response.json({ ok: true });
        } catch (err) {
          return toErrorResponse(err);
        }
      },
    },
  },
});
