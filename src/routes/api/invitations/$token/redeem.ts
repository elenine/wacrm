import { createFileRoute } from "@tanstack/react-router";
import { getDb } from "@/db";
import { redeemInvitation } from "@/db/services/invitations";
import { toErrorResponse } from "@/lib/auth/account";
import { hashInviteToken } from "@/lib/auth/invitations";
import { resolveSession } from "@/lib/auth/session";
import { getT } from "@/lib/i18n/translate";
import {
  checkRateLimit,
  getClientIp,
  rateLimitResponse,
  RATE_LIMITS,
} from "@/lib/rate-limit";

const t = getT("Api");

export const Route = createFileRoute("/api/invitations/$token/redeem")({
  server: {
    handlers: {
      POST: async ({ request, params }) => {
        try {
          const ip = getClientIp(request);
          const limit = checkRateLimit(
            `redeem:${ip}`,
            RATE_LIMITS.invitationRedeem,
          );
          if (!limit.success) return rateLimitResponse(limit);

          const token = params.token;
          if (!token || typeof token !== "string") {
            return Response.json(
              { error: t("invitations.missingToken") },
              { status: 400 },
            );
          }

          const db = getDb();
          const session = await resolveSession(request, db);
          if (!session) {
            return Response.json(
              { error: t("common.unauthorized") },
              { status: 401 },
            );
          }

          const accountId = await redeemInvitation(
            db,
            session.userId,
            hashInviteToken(token),
          );

          return Response.json({ ok: true, accountId });
        } catch (err) {
          return toErrorResponse(err);
        }
      },
    },
  },
});
