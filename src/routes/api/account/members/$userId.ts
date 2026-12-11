import { createFileRoute } from "@tanstack/react-router";
import {
  removeAccountMember,
  setMemberRole,
} from "@/db/services/account-members";
import { isUuid } from "@/lib/api/v1/pagination";
import { requireRole, toErrorResponse } from "@/lib/auth/account";
import { isAccountRole } from "@/lib/auth/roles";
import { getT } from "@/lib/i18n/translate";
import {
  checkRateLimit,
  rateLimitResponse,
  RATE_LIMITS,
} from "@/lib/rate-limit";

const t = getT("Api");

export const Route = createFileRoute("/api/account/members/$userId")({
  server: {
    handlers: {
      PATCH: async ({ request, params }) => {
        try {
          const ctx = await requireRole(request, "admin");

          const limit = checkRateLimit(
            `admin:memberRole:${ctx.userId}`,
            RATE_LIMITS.adminAction,
          );
          if (!limit.success) return rateLimitResponse(limit);

          if (!isUuid(params.userId)) {
            return Response.json(
              { error: "Target user not found" },
              { status: 404 },
            );
          }

          const body = (await request.json().catch(() => null)) as {
            role?: unknown;
          } | null;
          const role = body?.role;

          if (!isAccountRole(role)) {
            return Response.json(
              { error: t("account.members.roleInvalid") },
              { status: 400 },
            );
          }

          if (role === "owner") {
            return Response.json(
              { error: t("account.members.useTransferOwnership") },
              { status: 400 },
            );
          }

          await setMemberRole(ctx.db, ctx.userId, params.userId, role);

          return Response.json({ ok: true });
        } catch (err) {
          return toErrorResponse(err);
        }
      },
      DELETE: async ({ request, params }) => {
        try {
          const ctx = await requireRole(request, "admin");

          const limit = checkRateLimit(
            `admin:memberRemove:${ctx.userId}`,
            RATE_LIMITS.adminAction,
          );
          if (!limit.success) return rateLimitResponse(limit);

          if (!isUuid(params.userId)) {
            return Response.json(
              { error: "Target user not found" },
              { status: 404 },
            );
          }

          const { newAccountId } = await removeAccountMember(
            ctx.db,
            ctx.userId,
            params.userId,
          );

          return Response.json({
            ok: true,
            newPersonalAccountId: newAccountId,
          });
        } catch (err) {
          return toErrorResponse(err);
        }
      },
    },
  },
});
